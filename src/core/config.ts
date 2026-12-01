import fs from "node:fs";
import { configDir, configPath } from "./paths";
import type { EpConfig } from "./types";

export const DEFAULT_BASE_URL = "https://api.easyparcel.com";
/** Host of the organization product APIs (AI Agent, WhatsApp, Email, Workflow, CRM): /open-api/<product>/v1/… */
export const DEFAULT_ORG_API_BASE_URL = "https://app.easyparcel.com";
export const DEFAULT_API_VERSION = "2026-03";
export const DEFAULT_PROFILE = "default";
/** Fixed loopback port for the OAuth callback (register http://localhost:8788/callback). */
export const DEFAULT_CALLBACK_PORT = 8788;

/**
 * Built-in first-party OAuth client for the EasyParcel CLI.
 *
 * This is a PUBLIC client: the authorization_code + PKCE flow needs no secret,
 * so it is safe to ship. With this set, end users just run `ep auth login` —
 * no app creation, no client id/secret to manage.
 *
 * The current EasyParcel backend treats Developer-Hub apps as CONFIDENTIAL
 * clients (the token endpoint requires the secret), so we also ship a built-in
 * secret. Combined with PKCE this matches the standard posture for distributed
 * CLIs (gcloud/aws/etc.): the embedded secret only identifies the app and
 * cannot be used without a user completing the PKCE-protected consent flow.
 * The built-in secret is only used when the client id is the built-in one.
 *
 * This is the official public "EasyParcel CLI" app (empty secret; redirect URIs
 * http://localhost:8788/callback and http://127.0.0.1:8788/callback; registered by
 * ep_internal_api migrations/2026-10-09-register-cli-oauth-app-official.sql).
 * Override at runtime via --client-id / --client-secret / EASYPARCEL_CLIENT_ID /
 * `ep config set client_id <id>`.
 */
export const DEFAULT_CLIENT_ID = "3cc227a9-4700-4fe9-a382-09a975104019";
/**
 * The hosted MCP broker's own confidential client (it authenticates upstream with
 * EASYPARCEL_CLIENT_SECRET). Kept separate so the CLI's public app never carries the
 * broker's redirect URI or secret.
 */
export const MCP_BROKER_CLIENT_ID = "675a19ed-bb9b-4e88-b3e6-9b1b46ce745c";
// Intentionally empty: do NOT commit a real client secret here (it would ship in
// the published package). Provide it at runtime instead — EASYPARCEL_CLIENT_SECRET,
// --client-secret, or `ep auth login` against a public/PKCE client. See README.
export const DEFAULT_CLIENT_SECRET = "";

export function defaultConfig(): EpConfig {
  return {
    base_url: DEFAULT_BASE_URL,
    api_version: DEFAULT_API_VERSION,
    default_profile: DEFAULT_PROFILE,
  };
}

export function loadConfig(): EpConfig {
  try {
    const raw = fs.readFileSync(configPath(), "utf8");
    const parsed = JSON.parse(raw) as Partial<EpConfig>;
    return { ...defaultConfig(), ...parsed };
  } catch {
    return defaultConfig();
  }
}

export function saveConfig(cfg: EpConfig): void {
  ensureConfigDir();
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
}

export function ensureConfigDir(): void {
  fs.mkdirSync(configDir(), { recursive: true, mode: 0o700 });
}
