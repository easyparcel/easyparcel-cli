import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

vi.mock("../src/core/http", () => ({
  rawRequest: vi.fn(),
  sleep: vi.fn(async () => undefined),
}));
vi.mock("../src/core/tokens", () => ({
  getValidAccessToken: vi.fn(async () => "stored-token"),
  doRefresh: vi.fn(async () => undefined),
}));

import { rawRequest } from "../src/core/http";
import { buildContext } from "../src/core/context";
import { executeOperation, runOperation } from "../src/cli/run";
import { buildLongHelp } from "../src/cli/global";
import { buildServer, toolDescription } from "../src/mcp/server";
import { getMcpOperations, missingTargetListings, MCP_ALLOWED_OPERATIONS_ENV } from "../src/mcp/operations";
import { GROUPS, OPERATIONS, cliCommand, getOperation, mcpToolName, pathParams, requestParts, targetScope } from "../src/operations";
import type { Operation } from "../src/operations/types";
import { CliError, ExitCode } from "../src/core/errors";
import { SKILL_FILES } from "../src/generated/skills";

const raw = vi.mocked(rawRequest);
const ok = { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ status_code: 200, message: "Success", data: {} }) };
const call = (i = 0) => raw.mock.calls[i] as [string, { method: string; headers: Record<string, string>; body?: string }];

const ORG_OPS = OPERATIONS.filter((o) => o.host === "org");
let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ep-org-ops-"));
  process.env.EASYPARCEL_CONFIG_DIR = tmp;
  for (const k of ["EASYPARCEL_ACCOUNT_ID", "EASYPARCEL_ORGANIZATION_ID", "EASYPARCEL_ORG_API_BASE_URL", "EASYPARCEL_ACCESS_TOKEN", "EASYPARCEL_TOKEN"]) {
    delete process.env[k];
  }
  delete process.env[MCP_ALLOWED_OPERATIONS_ENV];
  raw.mockReset();
  raw.mockResolvedValue(ok);
});

afterEach(() => {
  delete process.env.EASYPARCEL_ACCOUNT_ID;
  delete process.env.EASYPARCEL_CONFIG_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Every organization operation with its example as input: method, path + query, JSON body (null =
// none) and whether it is mutating. Paths checked against the API route tables.
const EXPECTED: Array<[string, string, string, unknown, boolean]> = [
  ["ai-agent.usage", "GET", "/open-api/ai-agent/v1/usage", null, false],
  ["ai-agent.list", "GET", "/open-api/ai-agent/v1/agents?status=active", null, false],
  ["ai-agent.get", "GET", "/open-api/ai-agent/v1/agents/42", null, false],
  ["ai-agent.create", "POST", "/open-api/ai-agent/v1/agents", { name: "Support bot", system_prompt: "Answer shipping questions from the knowledge base only.", model_tier: "standard", knowledge_base_id: 7 }, true],
  ["ai-agent.update", "PUT", "/open-api/ai-agent/v1/agents/42?publish=1", { system_prompt: "Be concise. Escalate refunds to a human." }, true],
  ["ai-agent.activate", "POST", "/open-api/ai-agent/v1/agents/42/activate", {}, true],
  ["ai-agent.pause", "POST", "/open-api/ai-agent/v1/agents/42/pause", {}, true],
  ["ai-agent.test-chat", "POST", "/open-api/ai-agent/v1/agents/42/test-chat", { message: "How long does delivery take?" }, true],
  ["ai-agent.channels", "GET", "/open-api/ai-agent/v1/agents/42/channels", null, false],
  ["ai-agent.kb-list", "GET", "/open-api/ai-agent/v1/knowledge-bases", null, false],
  ["ai-agent.kb-get", "GET", "/open-api/ai-agent/v1/knowledge-bases/7", null, false],
  ["ai-agent.kb-create", "POST", "/open-api/ai-agent/v1/knowledge-bases", { name: "Shipping FAQ" }, true],
  ["ai-agent.doc-upload", "POST", "/open-api/ai-agent/v1/knowledge-bases/7/documents", { file_name: "faq.md", file_base64: "IyBGQVEK" }, true],
  ["ai-agent.doc-get", "GET", "/open-api/ai-agent/v1/knowledge-bases/7/documents/91", null, false],
  ["ai-agent.conversation-list", "GET", "/open-api/ai-agent/v1/conversations?status=handoff&limit=20", null, false],
  ["ai-agent.conversation-messages", "GET", "/open-api/ai-agent/v1/conversations/318/messages", null, false],
  ["ai-agent.conversation-reply", "POST", "/open-api/ai-agent/v1/conversations/318/reply", { text: "Your parcel is out for delivery today." }, true],
  ["ai-agent.conversation-handoff", "POST", "/open-api/ai-agent/v1/conversations/318/handoff", {}, true],
  ["ai-agent.conversation-resume", "POST", "/open-api/ai-agent/v1/conversations/318/resume", {}, true],
  ["whatsapp.info", "GET", "/open-api/waba/v1/me", null, false],
  ["whatsapp.usage", "GET", "/open-api/waba/v1/usage", null, false],
  ["whatsapp.numbers", "GET", "/open-api/waba/v1/numbers", null, false],
  ["whatsapp.template-list", "GET", "/open-api/waba/v1/templates?status=APPROVED", null, false],
  ["whatsapp.template-create", "POST", "/open-api/waba/v1/templates", { name: "order_update", language: "en", category: "UTILITY", body: "Hi {{1}}, your order {{2}} has shipped.", examples: ["Aisyah", "EI-12345"] }, true],
  ["whatsapp.send-template", "POST", "/open-api/waba/v1/messages/template", { template_name: "order_update", recipients: ["+60123456789"], template_variables: { "1": "Aisyah", "2": "EI-12345" } }, true],
  ["whatsapp.send-text", "POST", "/open-api/waba/v1/messages/text", { to: "+60123456789", text: "Thanks for reaching out! Your parcel is on the way." }, true],
  ["whatsapp.history", "GET", "/open-api/waba/v1/messages/history?date_from=2026-11-01&date_to=2026-11-30&limit=20", null, false],
  ["whatsapp.batch-list", "GET", "/open-api/waba/v1/messages/batches?date_from=2026-11-01&date_to=2026-11-30", null, false],
  ["whatsapp.batch-get", "GET", "/open-api/waba/v1/messages/batches/55", null, false],
  ["whatsapp.conversation-list", "GET", "/open-api/waba/v1/conversations?search=60123456789", null, false],
  ["whatsapp.conversation-messages", "GET", "/open-api/waba/v1/conversations/318/messages", null, false],
  ["whatsapp.message-stats", "GET", "/open-api/waba/v1/analysis/messages?date_from=2026-11-01&date_to=2026-11-30", null, false],
  ["email.usage", "GET", "/open-api/email/v1/usage", null, false],
  ["email.template-list", "GET", "/open-api/email/v1/templates?page=1&limit=20", null, false],
  ["email.template-get", "GET", "/open-api/email/v1/templates/12", null, false],
  ["email.template-create", "POST", "/open-api/email/v1/templates", { name: "Order shipped", subject: "Your order shipped", html_content: "<p>Hi {{name}}</p>" }, true],
  ["email.template-update", "PUT", "/open-api/email/v1/templates/12", { subject: "Your order is on its way" }, true],
  ["email.contact-list", "GET", "/open-api/email/v1/contacts?search=aisyah", null, false],
  ["email.contact-create", "POST", "/open-api/email/v1/contacts", { email: "customer@example.com", name: "Aisyah" }, true],
  ["email.contact-group-list", "GET", "/open-api/email/v1/contact-groups", null, false],
  ["email.send", "POST", "/open-api/email/v1/send", { from: "news@shop.example", from_name: "My Shop", to: ["customer@example.com"], subject: "Your order shipped", html: "<p>Hi!</p>" }, true],
  ["email.send-template", "POST", "/open-api/email/v1/send-template", { template_invoke_name: "order_shipped_12", template_id: 12, to: ["customer@example.com"], vars: { name: ["Aisyah"] } }, true],
  ["email.send-history", "GET", "/open-api/email/v1/send-history?date_from=2026-11-01&date_to=2026-11-30", null, false],
  ["email.stats-summary", "GET", "/open-api/email/v1/stats/summary?date_from=2026-11-01&date_to=2026-11-30", null, false],
  ["workflow.catalogue", "GET", "/open-api/workflow/v1/catalogue", null, false],
  ["workflow.list", "GET", "/open-api/workflow/v1/workflows", null, false],
  ["workflow.get", "GET", "/open-api/workflow/v1/workflows/12", null, false],
  ["workflow.create", "POST", "/open-api/workflow/v1/workflows", { name: "Tag repeat buyers", module: "order" }, true],
  ["workflow.save-draft", "PUT", "/open-api/workflow/v1/workflows/12/draft", { base_revision: 3, definition: { name: "Tag repeat buyers", module: "order" } }, true],
  ["workflow.replay", "POST", "/open-api/workflow/v1/workflows/12/replay", { version: 2 }, false],
  ["workflow.run-list", "GET", "/open-api/workflow/v1/runs?status=failed&limit=20", null, false],
  ["workflow.run-get", "GET", "/open-api/workflow/v1/runs/345", null, false],
  ["workflow.disable", "POST", "/open-api/workflow/v1/workflows/12/disable", {}, true],
  ["crm.me", "GET", "/open-api/crm/v1/me", null, false],
  ["crm.summary", "GET", "/open-api/crm/v1/summary", null, false],
  ["crm.dashboard", "GET", "/open-api/crm/v1/dashboard?period=30d", null, false],
  ["crm.activity", "GET", "/open-api/crm/v1/activity?customer_id=12&limit=20", null, false],
  ["crm.search", "POST", "/open-api/crm/v1/customers/search", { q: "aisyah", orders_min: 2, last_order: "within_days", last_order_days: 90, limit: 50, offset: 0 }, false],
  ["crm.count", "POST", "/open-api/crm/v1/customers/count", { q: "aisyah", orders_min: 2, last_order: "within_days", last_order_days: 90 }, false],
  ["crm.locations", "GET", "/open-api/crm/v1/customers/locations", null, false],
  ["crm.source-details", "GET", "/open-api/crm/v1/customers/source-details", null, false],
  ["crm.customer-get", "GET", "/open-api/crm/v1/customers/12", null, false],
  ["crm.customer-orders", "GET", "/open-api/crm/v1/customers/12/orders?limit=20", null, false],
  ["crm.customer-create", "POST", "/open-api/crm/v1/customers", { name: "Aisyah Rahman", phone: "+60123456789", emails: ["aisyah@example.com"], tag_ids: [3] }, true],
  ["crm.customer-update", "PATCH", "/open-api/crm/v1/customers/12", { name: "Aisyah R." }, true],
  ["crm.tag-assign", "POST", "/open-api/crm/v1/customers/tags/assign", { customer_ids: [12, 13], tag_ids: [3] }, true],
  ["crm.tag-unassign", "POST", "/open-api/crm/v1/customers/tags/remove", { customer_ids: [12], tag_ids: [3] }, true],
  ["crm.note-list", "GET", "/open-api/crm/v1/customers/12/notes?limit=20", null, false],
  ["crm.note-create", "POST", "/open-api/crm/v1/customers/12/notes", { body: "Prefers delivery after 6 PM." }, true],
  ["crm.note-delete", "DELETE", "/open-api/crm/v1/notes/34", null, true],
  ["crm.tag-list", "GET", "/open-api/crm/v1/tags", null, false],
  ["crm.tag-create", "POST", "/open-api/crm/v1/tags", { name: "VIP" }, true],
  ["crm.tag-rename", "PATCH", "/open-api/crm/v1/tags/3", { name: "VIP buyers" }, true],
  ["crm.tag-delete", "DELETE", "/open-api/crm/v1/tags/3", null, true],
  ["crm.segment-list", "GET", "/open-api/crm/v1/saved-segments", null, false],
  ["crm.segment-counts", "GET", "/open-api/crm/v1/saved-segments/counts?ids=3%2C5%2C9", null, false],
  ["crm.segment-create", "POST", "/open-api/crm/v1/saved-segments", { name: "Repeat buyers", filters: { orders_min: 2 } }, true],
  ["crm.segment-update", "PATCH", "/open-api/crm/v1/saved-segments/5", { name: "Loyal buyers" }, true],
  ["crm.segment-delete", "DELETE", "/open-api/crm/v1/saved-segments/5", null, true],
];

describe("organization operations: catalogue", () => {
  it("are exactly the expected set, in five groups, all organization-scoped on the org host", () => {
    expect(ORG_OPS.map((o) => o.id)).toEqual(EXPECTED.map((r) => r[0]));
    expect(GROUPS.slice(-5)).toEqual(["ai-agent", "whatsapp", "email", "workflow", "crm"]);
    for (const op of ORG_OPS) {
      expect(["ai-agent", "whatsapp", "email", "workflow", "crm"], op.id).toContain(op.group);
      expect(op.id.startsWith(`${op.group}.`), op.id).toBe(true);
      expect(targetScope(op), op.id).toBe("organization");
      expect(op.path, op.id).toMatch(/^open-api\/(ai-agent|waba|email|workflow|crm)\/v1\//);
      expect(op.summary.length, op.id).toBeGreaterThan(10);
    }
  });

  it("no Accounting commands, and no credit purchase, publish or enable", () => {
    const text = ORG_OPS.map((o) => `${o.id} ${o.path}`).join("\n");
    expect(text).not.toMatch(/accounting|purchase|credits\/buy|\/publish|\/enable/i);
  });

  it("CRM has only the API's routes: no export, import, merge, split, switch, Delete All or customer delete", () => {
    const crm = ORG_OPS.filter((o) => o.group === "crm");
    expect(crm).toHaveLength(26);
    const text = crm.map((o) => `${o.id} ${o.path}`).join("\n");
    expect(text).not.toMatch(/export|import|merge|split|enable|disable|refresh|data\/delete|duplicate|usage|entry/i);
    expect(crm.filter((o) => o.method === "DELETE").map((o) => o.path)).toEqual([
      "open-api/crm/v1/notes/{note_id}",
      "open-api/crm/v1/tags/{tag_id}",
      "open-api/crm/v1/saved-segments/{segment_id}",
    ]);
    // search and count are reads sent as POST
    expect(crm.filter((o) => o.method !== "GET" && !o.mutating).map((o) => o.id)).toEqual(["crm.search", "crm.count"]);
  });

  it("every GET reads its fields from the query string (never a GET body), and every placeholder is a required field", () => {
    for (const op of ORG_OPS) {
      if (op.method === "GET") expect(op.body === "none" || op.queryParams === "all", op.id).toBe(true);
      for (const name of pathParams(op.path)) {
        expect((op.schema as any)?.required ?? [], `${op.id} ${name}`).toContain(name);
        expect(op.bodyRequired, op.id).toBe(true);
      }
      if (op.mutating) expect(op.method, op.id).not.toBe("GET");
    }
  });

  it("ship with a bundled skill that covers every group", () => {
    const skill = SKILL_FILES.find((f) => f.path === "easyparcel-org-products/SKILL.md");
    expect(skill).toBeDefined();
    for (const group of ["ai-agent", "whatsapp", "email", "workflow", "crm"]) expect(skill!.content).toContain(`ep ${group} `);
    expect(skill!.content).toContain("Accounting has no API yet");
    expect(skill!.content).not.toContain("CRM and Accounting have no API");
    expect(skill!.content).not.toContain("\r");
  });

  it("CLI command names", () => {
    expect(cliCommand("email.send-template")).toBe("ep email send-template");
    expect(cliCommand("ai-agent.test-chat")).toBe("ep ai-agent test-chat");
    expect(cliCommand("workflow.run-list")).toBe("ep workflow run-list");
    expect(cliCommand("whatsapp.send-template")).toBe("ep whatsapp send-template");
    expect(cliCommand("crm.tag-assign")).toBe("ep crm tag-assign");
  });
});

describe("organization operations: request shape", () => {
  it("each sends method, URL, headers and body as the API expects", async () => {
    process.env.EASYPARCEL_ACCOUNT_ID = "123456"; // a default shipping account must not reach the org APIs
    const ctx = buildContext({ quiet: true, organization: "ABCDEF" });
    for (const [id, method, urlPath, body] of EXPECTED) {
      raw.mockClear();
      const op = getOperation(id)!;
      await executeOperation(ctx, op, { body: op.body === "none" ? undefined : op.example });
      expect(raw, id).toHaveBeenCalledOnce();
      const [url, req] = call(0);
      const u = new URL(url);
      expect(u.origin, id).toBe("https://app.easyparcel.com");
      expect(u.pathname + u.search, id).toBe(urlPath);
      expect(req.method, id).toBe(method);
      expect(req.headers["X-Organization-Id"], id).toBe("ABCDEF");
      expect(req.headers["X-Account-Id"], id).toBeUndefined();
      expect(req.headers.Authorization, id).toBe("Bearer stored-token");
      expect(req.body === undefined ? null : JSON.parse(req.body), id).toEqual(body);
      expect(req.headers["Content-Type"], id).toBe(body === null ? undefined : "application/json");
    }
  });

  it("a command run without --data names the missing id and its source", async () => {
    const ctx = buildContext({ quiet: true, organization: "ABCDEF" });
    await expect(executeOperation(ctx, getOperation("email.template-get")!)).rejects.toThrow(
      /needs template_id: .* It comes from `ep email template-list` \(templates\[\]\.id\)/,
    );
    // without a path id the usual body check still applies
    await expect(executeOperation(ctx, getOperation("email.send")!)).rejects.toThrow(/requires a request body/);
    expect(raw).not.toHaveBeenCalled();
  });

  it("follows org_api_base_url", async () => {
    await executeOperation(buildContext({ quiet: true, organization: "ABCDEF", orgApiBaseUrl: "http://localhost:3000/" }), getOperation("email.usage")!);
    expect(call(0)[0]).toBe("http://localhost:3000/open-api/email/v1/usage");
  });

  it("--account is ignored on an organization command (not sent)", async () => {
    const ctx = buildContext({ quiet: true, organization: "ABCDEF", account: "654321" });
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await runOperation(ctx, getOperation("workflow.list")!);
    } finally {
      err.mockRestore();
      out.mockRestore();
    }
    expect(call(0)[1].headers["X-Account-Id"]).toBeUndefined();
    expect(call(0)[1].headers["X-Organization-Id"]).toBe("ABCDEF");
  });

  it("a mutating dry-run shows the organization URL with the path filled and sends nothing", async () => {
    const out: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((c: any) => (out.push(String(c)), true));
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await runOperation(buildContext({ quiet: true, dryRun: true }), getOperation("ai-agent.update")!, {
        body: { agent_id: 42, publish: true, name: "Support bot" },
      });
    } finally {
      spy.mockRestore();
      err.mockRestore();
    }
    expect(JSON.parse(out.join(""))).toEqual({
      dry_run: true,
      operation: "ai-agent.update",
      method: "PUT",
      url: "https://app.easyparcel.com/open-api/ai-agent/v1/agents/42?publish=1",
      body: { name: "Support bot" },
    });
    expect(raw).not.toHaveBeenCalled();
  });
});

describe("requestParts", () => {
  const get = (id: string) => getOperation(id)!;

  it("returns a shipping operation's input untouched", () => {
    const body = { shipment: [{ weight: 1 }] };
    const parts = requestParts(get("shipment.quote"), body);
    expect(parts).toEqual({ path: "shipment/quotations", body });
    expect(parts.body).toBe(body);
  });

  it("fills and encodes placeholders, moves query fields, and converts booleans and lists", () => {
    expect(requestParts(get("ai-agent.doc-get"), { kb_id: 7, doc_id: "9 1" })).toEqual({
      path: "open-api/ai-agent/v1/knowledge-bases/7/documents/9%201",
      body: undefined,
    });
    expect(requestParts(get("whatsapp.conversation-list"), { alerted_only: true, search: "6012", status: "" })).toEqual({
      path: "open-api/waba/v1/conversations",
      body: undefined,
      query: { alerted_only: "1", search: "6012" },
    });
    expect(requestParts(get("ai-agent.update"), { agent_id: 4, publish: false, name: "x" })).toEqual({
      path: "open-api/ai-agent/v1/agents/4",
      body: { name: "x" },
      query: { publish: "0" },
    });
    expect(requestParts(get("email.template-list"), { status: ["a", "b"] }).query).toEqual({ status: "a,b" });
    expect(requestParts(get("email.usage"), undefined)).toEqual({ path: "open-api/email/v1/usage", body: undefined });
  });

  it("refuses a missing, empty, object or dot-only placeholder with a usage error naming its source", () => {
    for (const bad of [{}, { template_id: "" }, { template_id: { id: 1 } }, { template_id: ".." }, { template_id: "." }]) {
      try {
        requestParts(get("email.template-get"), bad);
        expect.unreachable(JSON.stringify(bad));
      } catch (e) {
        expect(e).toBeInstanceOf(CliError);
        expect((e as CliError).exitCode).toBe(ExitCode.USAGE);
        expect((e as CliError).message).toContain("'email.template-get' needs template_id");
        expect((e as CliError).message).toContain("`ep email template-list` (templates[].id)");
      }
    }
    // a slash cannot climb out of the segment
    expect(requestParts(get("email.template-get"), { template_id: "../quota" }).path).toBe("open-api/email/v1/templates/..%2Fquota");
  });
});

describe("organization operations: help, describe and MCP", () => {
  it("help names the organization endpoint and the org header", () => {
    const help = buildLongHelp(getOperation("email.send-template")!);
    expect(help).toContain("Endpoint: POST /open-api/email/v1/send-template on the organization API");
    expect(help).toContain("Sends X-Organization-Id");
    expect(help).toMatch(/template_invoke_name\s+← ep email template-get\s+\(template_invoke_name\)/);
    expect(help).toMatch(/organization_id\s+← ep org list/);
    expect(help).not.toContain("/open_api/{version}/");
  });

  it("tool descriptions say which org header is needed and how arguments are sent", () => {
    for (const op of ORG_OPS) {
      const text = toolDescription(op);
      expect(text, op.id).toContain("Needs the X-Organization-Id header: pass organization_id");
      expect(text, op.id).toContain(`Endpoint: ${op.method} /${op.path} (organization API).`);
      expect(text, op.id).toContain("organization_id from ep_organization_list ([].organization_id)");
      expect(text.includes("MUTATING"), op.id).toBe(Boolean(op.mutating));
    }
    expect(toolDescription(getOperation("account.wallet")!)).toBe(
      "Get credit wallet and free-credit balances. Endpoint: GET /open_api/{version}/wallet. " +
        "Prerequisites: account_id from ep_account_list ([].account_id) when the login covers all your accounts.",
    );
  });

  async function connect(server: ReturnType<typeof buildServer>): Promise<Client> {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientSide);
    return client;
  }

  it("the MCP tool list has every organization tool with the right read-only flag", async () => {
    buildContext({ quiet: true });
    const client = await connect(buildServer());
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(OPERATIONS.length);
    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const [id, , , , mutating] of EXPECTED) {
      const tool = byName.get(mcpToolName(getOperation(id)!));
      expect(tool, id).toBeDefined();
      expect(tool!.annotations?.readOnlyHint, id).toBe(!mutating);
      expect(tool!.annotations?.destructiveHint, id).toBe(mutating);
    }
    expect(byName.get("ep_workflow_replay")!.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("ep_whatsapp_send_template")!.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("ep_email_send")!.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("ep_ai_agent_list")!.annotations?.readOnlyHint).toBe(true);
    expect(Object.keys(byName.get("ep_email_usage")!.inputSchema.properties ?? {})).toEqual(["account_id", "organization_id"]);
    expect(byName.get("ep_email_template_get")!.inputSchema.required).toEqual(["template_id"]);
  });

  it("a hosted call takes organization_id from the arguments and fills the path from them", async () => {
    process.env.EASYPARCEL_ACCOUNT_ID = "123456";
    buildContext({ quiet: true, organization: "QWERTY" });
    const client = await connect(buildServer("client-token"));
    const res = await client.callTool({ name: "ep_email_template_update", arguments: { template_id: 12, subject: "Hi", organization_id: "ABCDEF" } });
    expect(res.isError).toBe(false);
    const [url, req] = call(0);
    expect(url).toBe("https://app.easyparcel.com/open-api/email/v1/templates/12");
    expect(req.method).toBe("PUT");
    expect(JSON.parse(req.body!)).toEqual({ subject: "Hi" });
    expect(req.headers.Authorization).toBe("Bearer client-token");
    expect(req.headers["X-Organization-Id"]).toBe("ABCDEF");
    expect(req.headers["X-Account-Id"]).toBeUndefined();
  });

  it("a missing path id is a tool error, not a request", async () => {
    buildContext({ quiet: true });
    const client = await connect(buildServer("client-token"));
    const res = await client.callTool({ name: "ep_workflow_disable", arguments: { organization_id: "ABCDEF" } });
    expect(res.isError).toBe(true);
    expect((res.content as Array<{ text: string }>)[0].text).toContain("needs workflow_id");
    expect(raw).not.toHaveBeenCalled();
  });
});

describe("CRM commands", () => {
  async function capture(fn: () => Promise<void>): Promise<string> {
    const out: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((c: any) => (out.push(String(c)), true));
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await fn();
    } finally {
      spy.mockRestore();
      err.mockRestore();
    }
    return out.join("");
  }

  async function connect(server: ReturnType<typeof buildServer>): Promise<Client> {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientSide);
    return client;
  }

  it("a write's dry-run shows the PATCH or DELETE it would send, and sends nothing", async () => {
    const ctx = buildContext({ quiet: true, dryRun: true, organization: "ABCDEF" });
    const patch = await capture(() =>
      runOperation(ctx, getOperation("crm.customer-update")!, { body: { customer_id: 12, name: "Aisyah R.", emails: { add: ["a@example.com"] } } }),
    );
    expect(JSON.parse(patch)).toEqual({
      dry_run: true,
      operation: "crm.customer-update",
      method: "PATCH",
      url: "https://app.easyparcel.com/open-api/crm/v1/customers/12",
      body: { name: "Aisyah R.", emails: { add: ["a@example.com"] } },
    });
    const del = await capture(() => runOperation(ctx, getOperation("crm.tag-delete")!, { body: { tag_id: 3 } }));
    expect(JSON.parse(del)).toEqual({
      dry_run: true,
      operation: "crm.tag-delete",
      method: "DELETE",
      url: "https://app.easyparcel.com/open-api/crm/v1/tags/3",
      body: null,
    });
    expect(raw).not.toHaveBeenCalled();
  });

  it("search is a read sent as POST: not mutating, so --dry-run does not hold it back, and its tool is read-only", async () => {
    const op = getOperation("crm.search")!;
    expect(op.mutating).toBeFalsy();
    const filter = { q: "aisyah", tag_ids: [3], limit: 100, offset: 100 };
    await capture(() => runOperation(buildContext({ quiet: true, dryRun: true, organization: "ABCDEF" }), op, { body: filter }));
    expect(raw).toHaveBeenCalledOnce();
    const [url, req] = call(0);
    expect(url).toBe("https://app.easyparcel.com/open-api/crm/v1/customers/search");
    expect(req.method).toBe("POST");
    expect(JSON.parse(req.body!)).toEqual(filter);
    expect(req.headers["X-Organization-Id"]).toBe("ABCDEF");

    buildContext({ quiet: true });
    const { tools } = await (await connect(buildServer())).listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const name of ["ep_crm_search", "ep_crm_count"]) {
      expect(byName.get(name)!.annotations?.readOnlyHint, name).toBe(true);
      expect(toolDescription(getOperation(name.replace("ep_crm_", "crm."))!), name).not.toContain("MUTATING");
    }
    expect(byName.get("ep_crm_tag_assign")!.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("ep_crm_segment_delete")!.annotations?.destructiveHint).toBe(true);
  });

  it("help names the limits the server enforces", () => {
    expect(buildLongHelp(getOperation("crm.search")!)).toContain("`limit` 1-100");
    expect(buildLongHelp(getOperation("crm.search")!)).toContain("at most 1 MB");
    for (const id of ["crm.activity", "crm.customer-orders", "crm.note-list"]) expect(buildLongHelp(getOperation(id)!), id).toContain("`limit` 1-100");
    for (const id of ["crm.tag-assign", "crm.tag-unassign"]) {
      const help = buildLongHelp(getOperation(id)!);
      expect(help, id).toContain("At most 1,000 customers per call");
      expect(help, id).toMatch(/customer_ids\s+← ep crm search\s+\(rows\[\]\.id\)/);
    }
  });

  it("a hosted tool call fills the path and sends the organization", async () => {
    buildContext({ quiet: true });
    const client = await connect(buildServer("client-token"));
    const res = await client.callTool({ name: "ep_crm_note_create", arguments: { customer_id: 12, body: "Call before noon.", organization_id: "ABCDEF" } });
    expect(res.isError).toBe(false);
    const [url, req] = call(0);
    expect(url).toBe("https://app.easyparcel.com/open-api/crm/v1/customers/12/notes");
    expect(JSON.parse(req.body!)).toEqual({ body: "Call before noon." });
    expect(req.headers["X-Organization-Id"]).toBe("ABCDEF");
  });

  it("before the CRM API is deployed on the host, a call answers ORG_API_NOT_AVAILABLE", async () => {
    raw.mockResolvedValueOnce({ status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: "<!DOCTYPE html><html></html>" });
    const env = await executeOperation(buildContext({ quiet: true, organization: "ABCDEF" }), getOperation("crm.me")!);
    expect(env).toMatchObject({ status_code: 404, code: "ORG_API_NOT_AVAILABLE", data: null });
    expect(env.message).toContain("https://app.easyparcel.com/open-api/crm/v1/me answered with a web page");
  });
});

describe("EP_MCP_ALLOWED_OPERATIONS and the organization tools", () => {
  const CHATGPT_SET =
    "shipment.quote,shipment.list,shipment.details,shipment.track,shipment.insurance-quote,courier.list,courier.dropoff-points,account.list";

  it("unset exposes every operation, the organization tools included", () => {
    const ops = getMcpOperations({});
    expect(ops).toBe(OPERATIONS);
    for (const op of ORG_OPS) expect(ops).toContain(op);
  });

  it("a set list exposes no organization tool unless it names one", () => {
    const ops = getMcpOperations({ [MCP_ALLOWED_OPERATIONS_ENV]: CHATGPT_SET });
    expect(ops.some((o: Operation) => o.host === "org")).toBe(false);
    expect(ops).toHaveLength(8);
  });

  it("naming one exposes just it, and the warning asks for organization.list", () => {
    const ops = getMcpOperations({ [MCP_ALLOWED_OPERATIONS_ENV]: `${CHATGPT_SET},ep_email_usage` });
    expect(ops.filter((o) => o.host === "org").map((o) => o.id)).toEqual(["email.usage"]);
    expect(missingTargetListings(ops)).toEqual(["organization.list"]);
    expect(missingTargetListings(getMcpOperations({ [MCP_ALLOWED_OPERATIONS_ENV]: "email.usage,organization.list" }))).toEqual([]);
  });
});
