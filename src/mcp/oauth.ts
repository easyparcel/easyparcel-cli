import http from "node:http";
import crypto from "node:crypto";
import { buildAuthUrl, exchangeCode, refreshToken } from "../core/oauth";
import { log } from "../core/logger";
import type { OAuthStore } from "./store";

/**
 * OAuth 2.1 authorization-server *proxy* for the HTTP MCP server.
 *
 * ChatGPT (and any MCP client following the MCP authorization spec) performs the
 * full OAuth dance — discovery, dynamic client registration, authorization-code +
 * PKCE — against THIS server. We don't store passwords or own identities: we relay
 * the user to EasyParcel's existing OAuth (`/oauth/login` + `/oauth/token`, the same
 * one `ep auth login` uses) with our built-in EasyParcel client, then hand the client
 * the resulting EasyParcel access token. Subsequent MCP calls carry that token as a
 * Bearer, which the per-session Server uses directly against the EasyParcel API.
 *
 * Endpoints served:
 *   GET  /.well-known/oauth-protected-resource   (RFC 9728; also with the MCP path appended)
 *   GET  /.well-known/oauth-authorization-server (RFC 8414)
 *   POST /register                               (RFC 7591 dynamic client registration)
 *   GET  /authorize                              (authorization endpoint, PKCE required)
 *   GET  /oauth/callback                         (callback from EasyParcel)
 *   POST /token                                  (token endpoint: code + refresh grants)
 *
 * State lives in a pluggable OAuthStore (in-memory by default, Redis when EP_MCP_REDIS_URL is
 * set). Registered clients, pending authorizations and issued codes all expire via the store's
 * TTL; codes are single-use. With Redis the state survives rollouts and is shared across replicas.
 */

export interface OAuthProxyOptions {
  /** EasyParcel API/OAuth base (e.g. https://api.easyparcel.com) — same as ctx.baseUrl. */
  easyparcelBaseUrl: string;
  /** Built-in EasyParcel OAuth client id (public client). */
  clientId: string;
  /** Built-in client secret, if the app is confidential (usually empty). */
  clientSecret?: string;
  /** Advertised scopes (EasyParcel has no granular scopes; informational). */
  scopes?: string[];
  /** Path of the MCP endpoint, e.g. "/mcp". The advertised `resource` is the public base plus this. */
  endpoint: string;
  /** Backing store for registered clients, pending auths and one-time codes (in-memory or Redis). */
  store: OAuthStore;
  /**
   * Redirect-URI hosts trusted enough to authorize a client we've never seen registered.
   * MCP clients (ChatGPT's end-user connector, OpenAI's platform "test connector" console,
   * Claude, ...) don't all go through OUR /register before /authorize — some replay a client_id
   * from a registration made against a different code path, a since-expired/lost record, or an
   * app-version-specific cache we were never told about. Rather than whack-a-mole seeding each
   * new client_id we see, auto-accept (and durably register) any client_id whose redirect_uri
   * points at one of these HTTPS, non-attacker-controlled hosts. PKCE + the real EasyParcel login
   * still gate the token, so this only affects our internal bookkeeping of "which app is asking."
   */
  trustedRedirectHosts?: string[];
}

/** Built-in trusted MCP-client redirect hosts (matched as the exact host or a subdomain). */
export const DEFAULT_TRUSTED_REDIRECT_HOSTS = [
  "chatgpt.com",
  "openai.com",
  "claude.ai",
  "claude.com",
  "anthropic.com",
];

/** True if `host` equals `trusted` or is a subdomain of it. */
function hostMatches(host: string, trusted: string): boolean {
  return host === trusted || host.endsWith(`.${trusted}`);
}

/** True if `redirectUri` is https (or loopback) and its host is in the trusted list. */
function isTrustedRedirect(redirectUri: string, trustedHosts: string[]): boolean {
  let u: URL;
  try {
    u = new URL(redirectUri);
  } catch {
    return false;
  }
  const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !loopback) return false;
  return loopback || trustedHosts.some((h) => hostMatches(u.hostname, h));
}

interface RegisteredClient {
  redirectUris: string[];
  name?: string;
  createdAt: number;
}

interface PendingAuth {
  clientId: string;
  clientRedirectUri: string;
  clientState?: string;
  clientCodeChallenge: string;
  clientCodeChallengeMethod: string;
  scope?: string;
  upstreamVerifier: string;
  upstreamRedirectUri: string;
  createdAt: number;
}

interface IssuedCode {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  epAccessToken: string;
  epRefreshToken?: string;
  epExpiresIn?: number;
  epTokenType?: string;
  createdAt: number;
}

const TEN_MIN = 10 * 60 * 1000;
// MCP clients (ChatGPT, Claude, ...) register ONCE when the connector is added, then keep
// reusing that client_id indefinitely — /authorize may not run again for months (e.g. only when
// the upstream EasyParcel session needs re-login). A short TTL here doesn't bound memory (Redis
// is durable, not the old in-memory cache this was tuned for) — it just silently breaks a client
// that goes quiet for longer than the window, reproducing the exact "invalid_client" bug this was
// meant to fix. Keep it long, and slide it forward on every successful /authorize (below).
const CLIENT_TTL = 10 * 365 * 24 * 60 * 60 * 1000; // ~10 years
const MAX_CLIENTS = 1000; // hard cap so unauthenticated /register can't grow storage unbounded

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function randomId(bytes = 32): string {
  return base64url(crypto.randomBytes(bytes));
}
/** Verify a PKCE code_verifier against a stored S256 challenge. */
function verifyPkce(verifier: string, challenge: string, method: string): boolean {
  if (method === "plain") return verifier === challenge;
  const computed = base64url(crypto.createHash("sha256").update(verifier).digest());
  // constant-time compare on equal-length buffers
  const a = Buffer.from(computed);
  const b = Buffer.from(challenge);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}
function oauthError(res: http.ServerResponse, status: number, error: string, desc?: string): void {
  sendJson(res, status, { error, ...(desc ? { error_description: desc } : {}) });
}

function readBody(req: http.IncomingMessage): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 1024 * 1024) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const ct = String(req.headers["content-type"] || "");
      try {
        if (ct.includes("application/json")) {
          const j = raw ? JSON.parse(raw) : {};
          const out: Record<string, string> = {};
          for (const [k, v] of Object.entries(j)) out[k] = Array.isArray(v) ? JSON.stringify(v) : String(v);
          resolve({ ...out, __json: raw });
        } else {
          const p = new URLSearchParams(raw);
          const out: Record<string, string> = {};
          for (const [k, v] of p.entries()) out[k] = v;
          resolve(out);
        }
      } catch {
        reject(new Error("invalid body"));
      }
    });
    req.on("error", reject);
  });
}

function errorRedirect(res: http.ServerResponse, redirectUri: string, error: string, state?: string, desc?: string): void {
  const u = new URL(redirectUri);
  u.searchParams.set("error", error);
  if (desc) u.searchParams.set("error_description", desc);
  if (state) u.searchParams.set("state", state);
  res.writeHead(302, { Location: u.toString() });
  res.end();
}

export interface OAuthProxy {
  /** Handle an OAuth/discovery request. Returns true if it owned the request. */
  tryHandle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, publicBase: string): Promise<boolean>;
  /** URL of the protected-resource metadata, for the 401 WWW-Authenticate header. */
  resourceMetadataUrl(publicBase: string): string;
}

const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource";

export function createOAuthProxy(opts: OAuthProxyOptions): OAuthProxy {
  const store = opts.store;
  const scopes = opts.scopes ?? ["easyparcel"];
  const trustedRedirectHosts = opts.trustedRedirectHosts ?? DEFAULT_TRUSTED_REDIRECT_HOSTS;
  // TTLs are enforced by the store (in-memory expiry or Redis PX); no manual sweep needed.

  const endpointPath = opts.endpoint === "/" ? "" : opts.endpoint;

  function resourceMetadataUrl(publicBase: string): string {
    return `${publicBase}${RESOURCE_METADATA_PATH}`;
  }

  async function tryHandle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    publicBase: string,
  ): Promise<boolean> {
    const path = url.pathname;
    const method = req.method ?? "GET";

    // --- Protected Resource Metadata (RFC 9728) ---
    // `resource` must equal the URL users enter for the server, path included. Clients that probe
    // instead of following WWW-Authenticate try the path-suffixed document first (RFC 9728 §3.1).
    if (path === RESOURCE_METADATA_PATH || path === `${RESOURCE_METADATA_PATH}${endpointPath}`) {
      sendJson(res, 200, {
        resource: `${publicBase}${endpointPath}`,
        authorization_servers: [publicBase],
        bearer_methods_supported: ["header"],
        scopes_supported: scopes,
      });
      return true;
    }

    // --- Authorization Server Metadata (RFC 8414) ---
    if (path === "/.well-known/oauth-authorization-server" || path === "/.well-known/openid-configuration") {
      sendJson(res, 200, {
        issuer: publicBase,
        authorization_endpoint: `${publicBase}/authorize`,
        token_endpoint: `${publicBase}/token`,
        registration_endpoint: `${publicBase}/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        scopes_supported: scopes,
      });
      return true;
    }

    // --- Dynamic Client Registration (RFC 7591) ---
    if (path === "/register" && method === "POST") {
      let body: Record<string, string>;
      try {
        body = await readBody(req);
      } catch {
        oauthError(res, 400, "invalid_request", "could not parse registration body");
        return true;
      }
      let meta: any = {};
      try {
        meta = body.__json ? JSON.parse(body.__json) : body;
      } catch {
        /* fall back to flat body */
        meta = body;
      }
      const redirectUris: string[] = Array.isArray(meta.redirect_uris) ? meta.redirect_uris : [];
      if (redirectUris.length === 0) {
        oauthError(res, 400, "invalid_redirect_uri", "redirect_uris is required");
        return true;
      }
      const bad = redirectUris.find((u) => {
        try {
          const parsed = new URL(u);
          return parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1";
        } catch {
          return true;
        }
      });
      if (bad) {
        oauthError(res, 400, "invalid_redirect_uri", `redirect_uri must be https (or localhost): ${bad}`);
        return true;
      }
      // Cap unauthenticated /register growth (RFC 7591). Records also expire via store TTL;
      // at the cap we shed load rather than evict, since a shared store has no cheap "oldest".
      if ((await store.count("client")) >= MAX_CLIENTS) {
        oauthError(res, 503, "temporarily_unavailable", "client registration limit reached; retry later");
        return true;
      }
      const clientId = randomId(24);
      await store.set("client", clientId, { redirectUris, name: meta.client_name, createdAt: Date.now() }, CLIENT_TTL);
      log.info(`Registered MCP OAuth client ${clientId} (${meta.client_name ?? "unnamed"}).`);
      sendJson(res, 201, {
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        redirect_uris: redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        client_name: meta.client_name,
        scope: scopes.join(" "),
      });
      return true;
    }

    // --- Authorization endpoint ---
    if (path === "/authorize" && method === "GET") {
      const q = url.searchParams;
      const clientId = q.get("client_id") ?? "";
      const redirectUri = q.get("redirect_uri") ?? "";
      const responseType = q.get("response_type");
      const codeChallenge = q.get("code_challenge");
      const codeChallengeMethod = q.get("code_challenge_method") ?? "plain";
      const clientState = q.get("state") ?? undefined;
      const scope = q.get("scope") ?? undefined;

      // Client / redirect_uri must be valid BEFORE we ever redirect (anti open-redirect).
      if (!clientId) {
        oauthError(res, 400, "invalid_client", "missing client_id");
        return true;
      }
      let client = await store.get<RegisteredClient>("client", clientId);
      if (!client && redirectUri && isTrustedRedirect(redirectUri, trustedRedirectHosts)) {
        // Unknown client, but the redirect lands on a host we trust (chatgpt.com, claude.ai, ...) —
        // some MCP client code paths replay a client_id without ever calling OUR /register (a
        // different app flow, a lost/expired record, ...). Auto-register it durably rather than
        // reject: the redirect target isn't attacker-controlled, and PKCE + the real EasyParcel
        // login still gate the token.
        client = { redirectUris: [redirectUri], name: "auto-trusted", createdAt: Date.now() };
        await store.set("client", clientId, client, CLIENT_TTL);
        log.info(`Auto-registered trusted client ${clientId} (redirect_uri host: ${new URL(redirectUri).hostname}).`);
      }
      if (!client) {
        oauthError(res, 400, "invalid_client", "unknown client_id (register first)");
        return true;
      }
      if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
        oauthError(res, 400, "invalid_request", "redirect_uri not registered for this client");
        return true;
      }
      // Slide the registration's expiry forward on every real use, so an actively-used client
      // never expires regardless of how long ago it originally registered.
      await store.set("client", clientId, client, CLIENT_TTL);
      if (responseType !== "code") {
        errorRedirect(res, redirectUri, "unsupported_response_type", clientState);
        return true;
      }
      if (!codeChallenge || codeChallengeMethod !== "S256") {
        errorRedirect(res, redirectUri, "invalid_request", clientState, "PKCE S256 code_challenge required");
        return true;
      }

      // Start our own authorization-code+PKCE flow with EasyParcel.
      const upstreamState = randomId(18);
      const upstreamVerifier = randomId(32);
      const upstreamChallenge = base64url(crypto.createHash("sha256").update(upstreamVerifier).digest());
      const upstreamRedirectUri = `${publicBase}/oauth/callback`;
      await store.set(
        "pending",
        upstreamState,
        {
          clientId,
          clientRedirectUri: redirectUri,
          clientState,
          clientCodeChallenge: codeChallenge,
          clientCodeChallengeMethod: codeChallengeMethod,
          scope,
          upstreamVerifier,
          upstreamRedirectUri,
          createdAt: Date.now(),
        },
        TEN_MIN,
      );

      // Do NOT relay the client-supplied scope upstream — EasyParcel has no granular scopes,
      // so forwarding arbitrary scope is an uncontrolled passthrough. Pin it (omit).
      const epUrl = buildAuthUrl({
        baseUrl: opts.easyparcelBaseUrl,
        clientId: opts.clientId,
        redirectUri: upstreamRedirectUri,
        challenge: upstreamChallenge,
        state: upstreamState,
      });
      res.writeHead(302, { Location: epUrl });
      res.end();
      return true;
    }

    // --- Callback from EasyParcel ---
    if (path === "/oauth/callback" && method === "GET") {
      const q = url.searchParams;
      const upstreamState = q.get("state") ?? "";
      const epCode = q.get("code");
      const epError = q.get("error");
      const p = await store.get<PendingAuth>("pending", upstreamState);
      if (!p) {
        sendJson(res, 400, { error: "invalid_state", error_description: "unknown or expired authorization state" });
        return true;
      }
      await store.del("pending", upstreamState);
      if (epError || !epCode) {
        errorRedirect(res, p.clientRedirectUri, epError || "access_denied", p.clientState);
        return true;
      }
      try {
        const tr = await exchangeCode({
          baseUrl: opts.easyparcelBaseUrl,
          clientId: opts.clientId,
          clientSecret: opts.clientSecret,
          redirectUri: p.upstreamRedirectUri,
          code: epCode,
          codeVerifier: p.upstreamVerifier,
          state: upstreamState,
        });
        if (!tr.access_token) {
          errorRedirect(res, p.clientRedirectUri, "server_error", p.clientState, "no access token from EasyParcel");
          return true;
        }
        const ourCode = randomId(32);
        await store.set(
          "code",
          ourCode,
          {
            clientId: p.clientId,
            redirectUri: p.clientRedirectUri,
            codeChallenge: p.clientCodeChallenge,
            codeChallengeMethod: p.clientCodeChallengeMethod,
            epAccessToken: tr.access_token,
            epRefreshToken: tr.refresh_token,
            epExpiresIn: tr.expires_in,
            epTokenType: tr.token_type,
            createdAt: Date.now(),
          },
          TEN_MIN,
        );
        const redir = new URL(p.clientRedirectUri);
        redir.searchParams.set("code", ourCode);
        if (p.clientState) redir.searchParams.set("state", p.clientState);
        res.writeHead(302, { Location: redir.toString() });
        res.end();
      } catch (e) {
        log.error(`OAuth callback exchange failed: ${(e as Error).message}`);
        errorRedirect(res, p.clientRedirectUri, "server_error", p.clientState, "token exchange failed");
      }
      return true;
    }

    // --- Token endpoint ---
    if (path === "/token" && method === "POST") {
      let body: Record<string, string>;
      try {
        body = await readBody(req);
      } catch {
        oauthError(res, 400, "invalid_request", "could not parse token request");
        return true;
      }
      const grant = body.grant_type;

      if (grant === "authorization_code") {
        const code = body.code ?? "";
        const verifier = body.code_verifier ?? "";
        const rec = await store.get<IssuedCode>("code", code);
        if (!rec) {
          oauthError(res, 400, "invalid_grant", "unknown or expired authorization code");
          return true;
        }
        await store.del("code", code); // single use
        if (body.client_id && body.client_id !== rec.clientId) {
          oauthError(res, 400, "invalid_grant", "client mismatch");
          return true;
        }
        if (body.redirect_uri && body.redirect_uri !== rec.redirectUri) {
          oauthError(res, 400, "invalid_grant", "redirect_uri mismatch");
          return true;
        }
        if (!verifier || !verifyPkce(verifier, rec.codeChallenge, rec.codeChallengeMethod)) {
          oauthError(res, 400, "invalid_grant", "PKCE verification failed");
          return true;
        }
        sendJson(res, 200, {
          access_token: rec.epAccessToken,
          token_type: rec.epTokenType || "Bearer",
          expires_in: rec.epExpiresIn ?? 3600,
          refresh_token: rec.epRefreshToken,
          scope: scopes.join(" "),
        });
        return true;
      }

      if (grant === "refresh_token") {
        const rt = body.refresh_token;
        if (!rt) {
          oauthError(res, 400, "invalid_request", "refresh_token required");
          return true;
        }
        try {
          const tr = await refreshToken({
            baseUrl: opts.easyparcelBaseUrl,
            clientId: opts.clientId,
            clientSecret: opts.clientSecret,
            refreshToken: rt,
          });
          sendJson(res, 200, {
            access_token: tr.access_token,
            token_type: tr.token_type || "Bearer",
            expires_in: tr.expires_in ?? 3600,
            refresh_token: tr.refresh_token ?? rt,
            scope: scopes.join(" "),
          });
        } catch (e) {
          oauthError(res, 400, "invalid_grant", (e as Error).message);
        }
        return true;
      }

      oauthError(res, 400, "unsupported_grant_type", `grant_type '${grant}' not supported`);
      return true;
    }

    return false;
  }

  return { tryHandle, resourceMetadataUrl };
}
