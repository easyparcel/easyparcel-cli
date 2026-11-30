import { rawRequest, sleep, type RawResponse } from "./http";
import { CliError, ExitCode } from "./errors";
import { log } from "./logger";
import { userAgent } from "./version";
import { getValidAccessToken, doRefresh } from "./tokens";
import { targetHeaders } from "./target";
import type { RuntimeContext } from "./context";
import { DEFAULT_ORG_API_BASE_URL } from "./config";
import type { Envelope } from "./types";

export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH";

/**
 * Which EasyParcel host a request goes to: "api", the shipping Open API on base_url (paths get
 * the /open_api/{version}/ prefix), or "org", the organization product APIs (AI Agent, WhatsApp,
 * Email, Workflow) on org_api_base_url, whose paths (open-api/<product>/v1/…) are used as written.
 */
export type ApiHost = "api" | "org";

export interface ApiRequestOptions {
  method: HttpMethod;
  /** Relative path (e.g. "shipment/quotations") or absolute (starts with http). */
  path: string;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  /** Send Authorization header (default true). */
  auth?: boolean;
  /** Prefix with /open_api/{api_version}/ (default true; never on the "org" host). */
  versioned?: boolean;
  /** The host to call (default "api"). */
  host?: ApiHost;
  retries?: number;
  /** Use this bearer token instead of the stored/profile token (per-request auth,
   *  e.g. the HTTP MCP server serving multiple users). Disables auto-refresh. */
  accessToken?: string;
  /** Extra request headers (e.g. X-Account-Id from an MCP tool argument or `ep api --header`).
   *  Applied last, replacing any default header of the same name (case-insensitive). */
  headers?: Record<string, string>;
  /** Send the context's target (--account / --organization, env, profile default) as
   *  X-Account-Id / X-Organization-Id (default true). Never sent with an accessToken override:
   *  a per-request bearer (hosted MCP) must not inherit this host's defaults.
   *  On the "org" host the shipping account is sent only when it came from the --account flag:
   *  an organization call does not act on a shipping account, and a profile / env default the
   *  organization is not linked to would make the API refuse the call. */
  target?: boolean;
}

/** Resolve a request path into a full URL, applying the version prefix (shipping API host only). */
export function buildUrl(
  ctx: RuntimeContext,
  path: string,
  versioned: boolean,
  query?: Record<string, string | number | boolean | undefined>,
  host: ApiHost = "api",
): string {
  let urlStr: string;
  let p = path.trim();
  if (/^https?:\/\//i.test(p)) {
    urlStr = p;
  } else if (host === "org") {
    urlStr = `${ctx.orgApiBaseUrl || DEFAULT_ORG_API_BASE_URL}/${p.replace(/^\/+/, "")}`;
  } else {
    p = p.replace(/^\/+/, "");
    if (versioned && !p.startsWith("open_api/")) {
      p = `open_api/${ctx.apiVersion}/${p}`;
    }
    urlStr = `${ctx.baseUrl}/${p}`;
  }
  const u = new URL(urlStr);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    }
  }
  return u.toString();
}

function truncate(s: string, max = 2000): string {
  return s.length > max ? s.slice(0, max) + `…(+${s.length - max} bytes)` : s;
}

async function callWithBackoff(fn: () => Promise<RawResponse>, retries: number): Promise<RawResponse> {
  let attempt = 0;
  let lastErr: unknown;
  while (attempt <= retries) {
    try {
      const res = await fn();
      if (res.status === 429 && attempt < retries) {
        const retryAfter = Number(res.headers["retry-after"]);
        const delay =
          Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : Math.min(1000 * 2 ** attempt, 8000);
        log.warn(`rate limited (429) — retrying in ${delay}ms (attempt ${attempt + 1}/${retries})`);
        await sleep(delay);
        attempt++;
        continue;
      }
      return res;
    } catch (e) {
      lastErr = e;
      if (attempt >= retries) break;
      const delay = Math.min(500 * 2 ** attempt, 8000);
      log.warn(`request failed (${(e as Error).message}) — retrying in ${delay}ms`);
      await sleep(delay);
      attempt++;
    }
  }
  throw new CliError(`Network error: ${(lastErr as Error)?.message ?? "unknown"}`, ExitCode.NETWORK, lastErr);
}

function parseEnvelope(res: RawResponse): Envelope {
  let body: any;
  try {
    body = res.body ? JSON.parse(res.body) : {};
  } catch {
    body = { message: res.body };
  }
  if (body && typeof body === "object" && !Array.isArray(body)) {
    if (typeof body.status_code !== "number") body.status_code = res.status;
    body._http_status = res.status;
    return body as Envelope;
  }
  // Array or scalar body → wrap into an envelope.
  return { status_code: res.status, _http_status: res.status, data: body } as Envelope;
}

/**
 * Perform an authenticated EasyParcel API request and return the parsed
 * response envelope. Handles version prefixing, bearer auth, a single
 * transparent token-refresh on 401, and 429/network backoff.
 *
 * Note: this does NOT throw on API-level errors (4xx envelopes / per-item
 * batch errors). It returns the envelope so callers can surface the full,
 * structured error to the user/agent; exit codes are decided by the runner.
 */
export async function apiRequest<T = unknown>(
  ctx: RuntimeContext,
  opts: ApiRequestOptions,
): Promise<Envelope<T>> {
  const versioned = opts.versioned !== false;
  const auth = opts.auth !== false;
  const host = opts.host ?? "api";
  const url = buildUrl(ctx, opts.path, versioned, opts.query, host);
  const bodyStr = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;

  let token = auth ? (opts.accessToken ?? (await getValidAccessToken(ctx))) : undefined;
  const accountId = host === "org" && !ctx.accountFromFlag ? undefined : ctx.accountId;
  const target =
    opts.target !== false && !opts.accessToken
      ? targetHeaders({ accountId, organizationId: ctx.organizationId })
      : {};

  const doCall = (tok?: string): Promise<RawResponse> => {
    const headers: Record<string, string> = { Accept: "application/json", "User-Agent": userAgent() };
    if (bodyStr !== undefined) headers["Content-Type"] = "application/json";
    if (tok) headers["Authorization"] = `Bearer ${tok}`;
    Object.assign(headers, target);
    for (const [k, v] of Object.entries(opts.headers ?? {})) {
      for (const existing of Object.keys(headers)) if (existing.toLowerCase() === k.toLowerCase()) delete headers[existing];
      headers[k] = v;
    }
    log.debug(`${opts.method} ${url}${bodyStr ? ` body=${truncate(bodyStr)}` : ""}`);
    return rawRequest(url, { method: opts.method, headers, body: bodyStr, timeoutMs: ctx.timeoutMs });
  };

  let res = await callWithBackoff(() => doCall(token), opts.retries ?? ctx.retries);

  if (res.status === 401 && auth && !opts.accessToken) {
    const refreshed = await doRefresh(ctx);
    if (refreshed) {
      token = refreshed;
      res = await callWithBackoff(() => doCall(token), opts.retries ?? ctx.retries);
    }
  }

  if (host === "org" && res.status < 400 && isHtml(res)) return notAnApi(url, res) as Envelope<T>;
  const env = parseEnvelope(res) as Envelope<T>;
  if (env.request_id) log.debug(`request_id=${env.request_id}`);
  return env;
}

function isHtml(res: RawResponse): boolean {
  const type = res.headers["content-type"];
  return /text\/html/i.test(Array.isArray(type) ? type.join(",") : String(type ?? ""));
}

/**
 * The portal host answers a path it does not serve with its web page (HTTP 200, text/html), e.g. a
 * product API that is not deployed there yet. Reported as not found instead of a 200 whose message
 * is a page of HTML.
 */
function notAnApi(url: string, res: RawResponse): Envelope {
  const where = new URL(url);
  return {
    status_code: 404,
    _http_status: res.status,
    code: "ORG_API_NOT_AVAILABLE",
    message: `${where.origin}${where.pathname} answered with a web page, not the API: this organization API is not available there yet (check org_api_base_url)`,
    data: null,
  };
}
