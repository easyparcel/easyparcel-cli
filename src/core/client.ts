import { rawRequest, sleep, type RawResponse } from "./http";
import { CliError, ExitCode } from "./errors";
import { log } from "./logger";
import { userAgent } from "./version";
import { getValidAccessToken, doRefresh } from "./tokens";
import { targetHeaders } from "./target";
import type { RuntimeContext } from "./context";
import type { Envelope } from "./types";

export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH";

export interface ApiRequestOptions {
  method: HttpMethod;
  /** Relative path (e.g. "shipment/quotations") or absolute (starts with http). */
  path: string;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  /** Send Authorization header (default true). */
  auth?: boolean;
  /** Prefix with /open_api/{api_version}/ (default true). */
  versioned?: boolean;
  retries?: number;
  /** Sending the request twice has the same effect as once, so it may be sent again when the outcome
   *  of the first is unknown (timeout, dropped connection). Default: true for GET, false otherwise. */
  repeatable?: boolean;
  /** Use this bearer token instead of the stored/profile token (per-request auth,
   *  e.g. the HTTP MCP server serving multiple users). Disables auto-refresh. */
  accessToken?: string;
  /** Extra request headers (e.g. X-Account-Id from an MCP tool argument or `ep api --header`).
   *  Applied last, replacing any default header of the same name (case-insensitive). */
  headers?: Record<string, string>;
  /** Send the context's target (--account / --organization, env, profile default) as
   *  X-Account-Id / X-Organization-Id (default true). Never sent with an accessToken override:
   *  a per-request bearer (hosted MCP) must not inherit this host's defaults. */
  target?: boolean;
}

/** Resolve a request path into a full URL, applying the version prefix. */
export function buildUrl(
  ctx: RuntimeContext,
  path: string,
  versioned: boolean,
  query?: Record<string, string | number | boolean | undefined>,
): string {
  let urlStr: string;
  let p = path.trim();
  if (/^https?:\/\//i.test(p)) {
    urlStr = p;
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

/** Most time one call spends waiting for a rate limit. Past it the 429 goes back to the caller:
 *  the API can ask for hours, and nobody is still waiting for the answer by then. */
const MAX_RATE_LIMIT_WAIT_MS = 60_000;

/** The request never reached the API, so sending it again cannot repeat its effect. */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);

function neverSent(e: unknown): boolean {
  return NOT_SENT.has((e as NodeJS.ErrnoException)?.code ?? "");
}

/** Retry-After in ms, when the header is a positive number of seconds. */
function retryAfterMs(res: RawResponse): number | undefined {
  const seconds = Number(res.headers["retry-after"]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

async function callWithBackoff(
  fn: () => Promise<RawResponse>,
  retries: number,
  repeatable: boolean,
): Promise<RawResponse> {
  let attempt = 0;
  let waited = 0;
  let lastErr: unknown;
  while (attempt <= retries) {
    try {
      const res = await fn();
      if (res.status === 429 && attempt < retries) {
        const delay = retryAfterMs(res) ?? Math.min(1000 * 2 ** attempt, 8000);
        if (waited + delay > MAX_RATE_LIMIT_WAIT_MS) return res;
        waited += delay;
        log.warn(`rate limited (429) — retrying in ${delay}ms (attempt ${attempt + 1}/${retries})`);
        await sleep(delay);
        attempt++;
        continue;
      }
      return res;
    } catch (e) {
      if (!repeatable && !neverSent(e)) {
        throw new CliError(
          `No answer from EasyParcel (${(e as Error).message}). The request may or may not have gone through, ` +
            `so it was not sent again. Check whether it took effect before repeating it.`,
          ExitCode.NETWORK,
          e,
        );
      }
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
 * transparent token-refresh on 401, and 429/network backoff. A request that is
 * not `repeatable` is never sent again once it may have reached the API.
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
  const url = buildUrl(ctx, opts.path, versioned, opts.query);
  const bodyStr = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;

  let token = auth ? (opts.accessToken ?? (await getValidAccessToken(ctx))) : undefined;
  const target =
    opts.target !== false && !opts.accessToken
      ? targetHeaders({ accountId: ctx.accountId, organizationId: ctx.organizationId })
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

  const retries = opts.retries ?? ctx.retries;
  const repeatable = opts.repeatable ?? opts.method === "GET";
  let res = await callWithBackoff(() => doCall(token), retries, repeatable);

  if (res.status === 401 && auth && !opts.accessToken) {
    const refreshed = await doRefresh(ctx);
    if (refreshed) {
      token = refreshed;
      res = await callWithBackoff(() => doCall(token), retries, repeatable);
    }
  }

  const env = parseEnvelope(res) as Envelope<T>;
  const retryMs = res.status === 429 ? retryAfterMs(res) : undefined;
  if (retryMs) env._retry_after_seconds = Math.ceil(retryMs / 1000);
  if (env.request_id) log.debug(`request_id=${env.request_id}`);
  return env;
}
