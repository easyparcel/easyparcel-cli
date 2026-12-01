import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";

vi.mock("../src/core/http", () => ({
  rawRequest: vi.fn(),
  sleep: vi.fn(async () => undefined),
}));
vi.mock("../src/core/tokens", () => ({
  getValidAccessToken: vi.fn(async () => "stored-token"),
  doRefresh: vi.fn(async () => undefined),
}));

import { rawRequest } from "../src/core/http";
import { apiRequest, buildUrl } from "../src/core/client";
import { buildContext } from "../src/core/context";
import { DEFAULT_ORG_API_BASE_URL } from "../src/core/config";
import { configPath } from "../src/core/paths";
import { addGlobalOptions } from "../src/cli/global";
import { apiHostFor, registerApi } from "../src/cli/api";
import { executeOperation, runOperation } from "../src/cli/run";
import { OPERATIONS, getOperation, targetScope } from "../src/operations";

const raw = vi.mocked(rawRequest);
const ok = { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ status_code: 200, data: {} }) };
const call = (i = 0) => raw.mock.calls[i] as [string, { method: string; headers: Record<string, string>; body?: string }];

const ENV_KEYS = [
  "EASYPARCEL_BASE_URL",
  "EASYPARCEL_ORG_API_BASE_URL",
  "EASYPARCEL_ACCOUNT_ID",
  "EASYPARCEL_ORGANIZATION_ID",
  "EASYPARCEL_PROFILE",
  "EASYPARCEL_ACCESS_TOKEN",
  "EASYPARCEL_TOKEN",
];
let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ep-org-host-"));
  process.env.EASYPARCEL_CONFIG_DIR = tmp;
  for (const k of ENV_KEYS) delete process.env[k];
  raw.mockReset();
  raw.mockResolvedValue(ok);
});

afterEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  delete process.env.EASYPARCEL_CONFIG_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function quietOutput<T>(fn: () => Promise<T>): Promise<T> {
  const o = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const e = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  return fn().finally(() => {
    o.mockRestore();
    e.mockRestore();
  });
}

describe("org_api_base_url resolution", () => {
  it("defaults to https://app.easyparcel.com", () => {
    expect(DEFAULT_ORG_API_BASE_URL).toBe("https://app.easyparcel.com");
    expect(buildContext({ quiet: true }).orgApiBaseUrl).toBe("https://app.easyparcel.com");
  });

  it("flag > EASYPARCEL_ORG_API_BASE_URL > config org_api_base_url > default, trailing slash dropped", () => {
    fs.writeFileSync(configPath(), JSON.stringify({ org_api_base_url: "https://config.example.test/" }));
    expect(buildContext({ quiet: true }).orgApiBaseUrl).toBe("https://config.example.test");
    process.env.EASYPARCEL_ORG_API_BASE_URL = "https://env.example.test//";
    expect(buildContext({ quiet: true }).orgApiBaseUrl).toBe("https://env.example.test");
    expect(buildContext({ quiet: true, orgApiBaseUrl: "http://localhost:3000/" }).orgApiBaseUrl).toBe("http://localhost:3000");
  });

  it("is independent of base_url", () => {
    process.env.EASYPARCEL_BASE_URL = "https://api.example.test";
    const ctx = buildContext({ quiet: true });
    expect(ctx.baseUrl).toBe("https://api.example.test");
    expect(ctx.orgApiBaseUrl).toBe("https://app.easyparcel.com");
  });

  it("is a settable config key and a global flag on every command", () => {
    const program = new Command();
    addGlobalOptions(program);
    expect(program.options.map((o) => o.long)).toContain("--org-api-base-url");
    const src = fs.readFileSync(new URL("../src/cli/config.ts", import.meta.url), "utf8");
    expect(src).toMatch(/SETTABLE[^\n]*"org_api_base_url"/);
  });
});

describe("buildUrl / apiRequest on the org host", () => {
  it("uses the path as written on org_api_base_url, with no version prefix", () => {
    const ctx = buildContext({ quiet: true, orgApiBaseUrl: "https://org.example.test" });
    expect(buildUrl(ctx, "open-api/email/v1/quota", true, undefined, "org")).toBe("https://org.example.test/open-api/email/v1/quota");
    expect(buildUrl(ctx, "/open-api/waba/v1/templates", true, { status: "APPROVED" }, "org")).toBe(
      "https://org.example.test/open-api/waba/v1/templates?status=APPROVED",
    );
    // the shipping API keeps its prefix
    expect(buildUrl(ctx, "wallet", true)).toBe("https://api.easyparcel.com/open_api/2026-03/wallet");
  });

  it("sends X-Organization-Id but not the default shipping account; an --account flag is sent", async () => {
    process.env.EASYPARCEL_ACCOUNT_ID = "123456";
    const ctx = buildContext({ quiet: true, organization: "ABCDEF" });
    await apiRequest(ctx, { method: "GET", path: "open-api/email/v1/quota", host: "org" });
    expect(call(0)[1].headers["X-Organization-Id"]).toBe("ABCDEF");
    expect(call(0)[1].headers["X-Account-Id"]).toBeUndefined();
    expect(call(0)[1].headers.Authorization).toBe("Bearer stored-token");
    // the shipping API still gets both, as before
    await apiRequest(ctx, { method: "GET", path: "wallet" });
    expect(call(1)[1].headers["X-Account-Id"]).toBe("123456");
    expect(call(1)[1].headers["X-Organization-Id"]).toBe("ABCDEF");
    const flagged = buildContext({ quiet: true, organization: "ABCDEF", account: "654321" });
    await apiRequest(flagged, { method: "GET", path: "open-api/email/v1/quota", host: "org" });
    expect(call(2)[1].headers["X-Account-Id"]).toBe("654321");
  });

  it("reports a web page answer (an API not deployed on that host) as not found", async () => {
    raw.mockResolvedValueOnce({ status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: "<!DOCTYPE html><html></html>" });
    const env = await apiRequest(buildContext({ quiet: true }), { method: "GET", path: "open-api/email/v1/quota", host: "org", auth: false });
    expect(env).toMatchObject({ status_code: 404, _http_status: 200, code: "ORG_API_NOT_AVAILABLE", data: null });
    expect(env.message).toContain("https://app.easyparcel.com/open-api/email/v1/quota answered with a web page");
    // the shipping API host is untouched by this
    raw.mockResolvedValueOnce({ status: 200, headers: { "content-type": "text/html" }, body: "<html></html>" });
    const shipping = await apiRequest(buildContext({ quiet: true }), { method: "GET", path: "wallet", auth: false });
    expect(shipping.status_code).toBe(200);
  });
});

describe("ep api routing", () => {
  it("picks the org host for an open-api/ path or --org-api, else the shipping API", () => {
    expect(apiHostFor("open-api/ai-agent/v1")).toBe("org");
    expect(apiHostFor("/open-api/waba/v1/me")).toBe("org");
    expect(apiHostFor("shipment/quotations")).toBe("api");
    expect(apiHostFor("open_api/2026-03/wallet")).toBe("api");
    expect(apiHostFor("ai-agent/v1/usage", true)).toBe("org");
  });

  async function runApi(args: string[]): Promise<void> {
    const program = new Command();
    program.exitOverride();
    addGlobalOptions(program, { includeColor: true });
    program.hook("preAction", (_cmd, action) => {
      buildContext({ ...action.optsWithGlobals(), quiet: true });
    });
    registerApi(program);
    await quietOutput(() => program.parseAsync(["node", "ep", "api", ...args]));
  }

  it("sends open-api/ paths to org_api_base_url unversioned, with the organization header", async () => {
    process.env.EASYPARCEL_ACCOUNT_ID = "123456";
    await runApi(["GET", "open-api/ai-agent/v1", "--no-auth"]);
    expect(call(0)[0]).toBe("https://app.easyparcel.com/open-api/ai-agent/v1");
    expect(call(0)[1].headers.Authorization).toBeUndefined();
    await runApi(["GET", "open-api/email/v1/quota", "--organization", "ABCDEF"]);
    expect(call(1)[0]).toBe("https://app.easyparcel.com/open-api/email/v1/quota");
    expect(call(1)[1].headers["X-Organization-Id"]).toBe("ABCDEF");
    expect(call(1)[1].headers["X-Account-Id"]).toBeUndefined();
    await runApi(["GET", "open-api/waba/v1/templates", "--query", '{"status":"APPROVED"}', "--org-api-base-url", "http://localhost:3000"]);
    expect(call(2)[0]).toBe("http://localhost:3000/open-api/waba/v1/templates?status=APPROVED");
    await runApi(["GET", "ai-agent/v1/usage", "--org-api"]);
    expect(call(3)[0]).toBe("https://app.easyparcel.com/ai-agent/v1/usage");
  });

  it("keeps shipping paths on base_url with the version prefix and the account header", async () => {
    process.env.EASYPARCEL_ACCOUNT_ID = "123456";
    await runApi(["GET", "wallet"]);
    expect(call(0)[0]).toBe("https://api.easyparcel.com/open_api/2026-03/wallet");
    expect(call(0)[1].headers["X-Account-Id"]).toBe("123456");
    await runApi(["POST", "shipment/quotations", "--data", '{"shipment":[]}']);
    expect(call(1)[0]).toBe("https://api.easyparcel.com/open_api/2026-03/shipment/quotations");
    expect(call(1)[1].body).toBe('{"shipment":[]}');
  });
});

// The shipping operations as they were before the organization APIs were added. A change here is
// a change to a published command and MCP tool.
const SHIPPING_OPERATIONS: Array<[string, string, string, boolean, string, string | null]> = [
  ["shipment.quote", "POST", "shipment/quotations", false, "json", "account"],
  ["shipment.coupon-list", "GET", "shipment/get_coupon_list", false, "json", "account"],
  ["shipment.submit", "POST", "shipment/submit_orders", true, "json", "account"],
  ["shipment.list", "POST", "shipment/list", false, "json", "account"],
  ["shipment.details", "POST", "shipment/details", false, "json", "account"],
  ["shipment.cancel", "POST", "shipment/cancel", true, "json", "account"],
  ["shipment.track", "POST", "shipment/tracking_status", false, "json", "account"],
  ["shipment.insurance-quote", "POST", "insurance_quotations", false, "json", "account"],
  ["shipment.parcel-categories", "GET", "parcel_category/list", false, "none", "account"],
  ["shipment.bulk-awbs", "GET", "shipment/bulk_awbs", false, "json", "account"],
  ["courier.list", "GET", "courier/list", false, "json", "account"],
  ["courier.dropoff-points", "POST", "courier/get_courier_dropoff_points", false, "json", "account"],
  ["ondemand.quote", "POST", "ondemand/quotation", false, "json", "account"],
  ["ondemand.order", "POST", "ondemand/order", true, "json", "account"],
  ["ondemand.coupon-list", "GET", "ondemand/get_coupon_list", false, "json", "account"],
  ["ondemand.cancel", "POST", "ondemand/cancel", true, "json", "account"],
  ["ondemand.list", "POST", "ondemand/list", false, "json", "account"],
  ["ondemand.details", "POST", "ondemand/details", false, "json", "account"],
  ["account.info", "GET", "account/get_account_information", false, "none", "account"],
  ["account.wallet", "GET", "wallet", false, "none", "account"],
  ["account.list", "GET", "account/list_accounts", false, "none", null],
  ["organization.list", "GET", "organization/list", false, "none", null],
  ["einvoice.verify-access", "POST", "einvoice/malaysia/verify_access", false, "json", "account"],
  ["einvoice.submit", "POST", "einvoice/malaysia/submit", true, "json", "account"],
  ["address.search", "GET", "address/search", false, "json", "account"],
];

describe("existing shipping operations are unchanged", () => {
  it("the same 25 operations, in order, with the same method, path, mutating flag, body and target", () => {
    const shipping = OPERATIONS.filter((o) => o.host === undefined);
    expect(shipping.map((o) => [o.id, o.method, o.path, Boolean(o.mutating), o.body, targetScope(o) ?? null])).toEqual(SHIPPING_OPERATIONS);
    expect(OPERATIONS.slice(0, SHIPPING_OPERATIONS.length).map((o) => o.id)).toEqual(SHIPPING_OPERATIONS.map((r) => r[0]));
    for (const o of shipping) expect(o.queryParams, o.id).toBeUndefined();
  });

  it("each sends its body untouched to base_url/open_api/{version}/<path>, with the account and organization headers", async () => {
    process.env.EASYPARCEL_ACCOUNT_ID = "123456";
    const ctx = buildContext({ quiet: true, organization: "ABCDEF" });
    for (const [id, method, p, , bodyKind, scope] of SHIPPING_OPERATIONS) {
      raw.mockClear();
      const op = getOperation(id)!;
      const body = bodyKind === "json" ? (op.example ?? { probe: true }) : undefined;
      await executeOperation(ctx, op, { body });
      const [url, req] = call(0);
      expect(url, id).toBe(`https://api.easyparcel.com/open_api/2026-03/${p}`);
      expect(req.method, id).toBe(method);
      expect(req.body, id).toBe(body === undefined ? undefined : JSON.stringify(body));
      if (scope === null) {
        expect(req.headers["X-Account-Id"], id).toBeUndefined();
      } else {
        expect(req.headers["X-Account-Id"], id).toBe("123456");
        expect(req.headers["X-Organization-Id"], id).toBe("ABCDEF");
      }
    }
  });

  it("a shipping dry-run prints the same URL and body as before", async () => {
    const op = getOperation("shipment.cancel")!;
    const out: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((c: any) => (out.push(String(c)), true));
    try {
      await runOperation(buildContext({ quiet: true, dryRun: true }), op, { body: op.example });
    } finally {
      spy.mockRestore();
    }
    expect(JSON.parse(out.join(""))).toEqual({
      dry_run: true,
      operation: "shipment.cancel",
      method: "POST",
      url: "https://api.easyparcel.com/open_api/2026-03/shipment/cancel",
      body: op.example,
    });
    expect(raw).not.toHaveBeenCalled();
  });
});
