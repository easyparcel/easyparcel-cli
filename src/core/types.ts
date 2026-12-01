// Shared type definitions for the EasyParcel CLI core.

export type Format = "json" | "pretty" | "table" | "ndjson" | "csv";

/** Persisted, non-secret CLI configuration (~/.easyparcel/config.json). */
export interface EpConfig {
  base_url: string;
  api_version: string;
  default_profile: string;
  /** Optional host of the organization product APIs (else DEFAULT_ORG_API_BASE_URL). */
  org_api_base_url?: string;
  /** Optional override for the built-in OAuth client id (else DEFAULT_CLIENT_ID). */
  client_id?: string;
  /** Optional saved defaults used by Layer-1 shortcuts (e.g. a default sender). */
  defaults?: Record<string, unknown>;
}

/** Per-profile secrets stored in ~/.easyparcel/credentials.json (chmod 0600). */
export interface ProfileCredentials {
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  /** ISO timestamp when the access token expires. */
  expires_at?: string;
  refresh_token_expires_at?: string;
  /** ISO timestamp when these tokens were obtained. */
  obtained_at?: string;
  client_id?: string;
  client_secret?: string;
  scope?: string;
  /** Human label for the connected account (best-effort). */
  account_label?: string;
  /** The shipping account this profile's token is bound to (from the token itself). */
  account_id?: number | string;
  /** True when the login covers all the person's accounts (identity token): the target is named per call. */
  identity?: boolean;
  /** Account sent as X-Account-Id when no --account flag / EASYPARCEL_ACCOUNT_ID is given (`ep account use`). */
  default_account_id?: number | string;
  /** Organization id or ref sent as X-Organization-Id by default (`ep org use`). */
  default_organization_id?: string;
  /**
   * Internal marker: which backend holds this profile's secret fields.
   * "keychain" → access/refresh/client_secret live in the OS keychain and are
   * absent from the file index. "file" (or undefined, legacy) → everything is in
   * the 0600 credentials.json. Stripped before credentials are returned to callers.
   */
  storage?: "keychain" | "file";
}

export interface CredentialStore {
  version: number;
  profiles: Record<string, ProfileCredentials>;
}

/** OAuth token endpoint response (see /oauth/token). */
export interface TokenResponse {
  token_type: string;
  expires_in?: number;
  expires_at?: string;
  access_token: string;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  refresh_token_expires_at?: string;
  scope?: string;
  app?: unknown;
}

/** Standard EasyParcel response envelope. */
export interface Envelope<T = unknown> {
  status_code: number;
  request_id?: string;
  message?: string;
  data: T;
  error?: unknown;
  /** HTTP status attached by the client (may differ from status_code). */
  _http_status?: number;
  [k: string]: unknown;
}
