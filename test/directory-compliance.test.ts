import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { discoverOAuthProtectedResourceMetadata } from "@modelcontextprotocol/sdk/client/auth.js";
import { buildServer } from "../src/mcp/server";
import { startHttpMcpServer, type HttpMcpServerHandle } from "../src/mcp/http";
import { buildContext } from "../src/core/context";

// Rules connector directories check a hosted MCP server against, e.g.
// https://claude.com/docs/connectors/building/review-criteria and .../authentication

type Tool = Awaited<ReturnType<Client["listTools"]>>["tools"][number];

let tmp: string;
let tools: Tool[];
const handles: HttpMcpServerHandle[] = [];

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ep-directory-"));
  process.env.EASYPARCEL_CONFIG_DIR = tmp;
  for (const k of ["EP_MCP_REDIS_URL", "REDIS_URL", "EP_MCP_ALLOWED_OPERATIONS"]) delete process.env[k];
  buildContext({ quiet: true });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await buildServer().connect(serverSide);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientSide);
  ({ tools } = await client.listTools());
});

afterAll(async () => {
  for (const h of handles) await h.close();
  delete process.env.EASYPARCEL_CONFIG_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Every `description` string a tool sends to the client: its own and those in its schemas. */
function descriptions(tool: Tool): string[] {
  const found: string[] = [tool.description ?? ""];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node)) {
      if (k === "description" && typeof v === "string") found.push(v);
      else walk(v);
    }
  };
  walk(tool.inputSchema);
  walk(tool.outputSchema);
  return found;
}

describe("tool descriptions state facts", () => {
  const BANNED: Array<[string, RegExp]> = [
    ["names another tool", /\bep_[a-z]+_/],
    ["tells the model to call something first", /\b(call|run)\b.*\bfirst\b/i],
    ["names a CLI command", /`(ep|ondemand|shipment|courier|account|organization) |\bThe CLI\b/],
    ["names a CLI flag", /(^|\s)--[a-z]/],
  ];
  for (const [what, pattern] of BANNED) {
    it(`no description ${what}`, () => {
      const hits = tools.flatMap((t) => descriptions(t).filter((d) => pattern.test(d)).map((d) => `${t.name}: ${d}`));
      expect(hits).toEqual([]);
    });
  }

  it("only the tools that spend credit say so", () => {
    const spends = tools.filter((t) => /deducts/.test(t.description ?? "")).map((t) => t.name);
    expect(spends).toEqual(["ep_shipment_submit", "ep_ondemand_order"]);
  });
});

describe("tool names and annotations", () => {
  it("every tool has a title, both hints and a name of at most 64 characters", () => {
    for (const t of tools) {
      expect(t.name.length, t.name).toBeLessThanOrEqual(64);
      expect(t.annotations?.title, t.name).toBeTruthy();
      expect(typeof t.annotations?.readOnlyHint, t.name).toBe("boolean");
      expect(t.annotations?.destructiveHint, t.name).toBe(!t.annotations?.readOnlyHint);
    }
  });
});

describe("protected resource metadata", () => {
  async function start(endpoint: string): Promise<string> {
    const h = await startHttpMcpServer({ port: 0, host: "127.0.0.1", path: endpoint, requireAuth: true, oauth: true });
    handles.push(h);
    return `http://127.0.0.1:${h.port}`;
  }

  it("`resource` is the full MCP URL, at the root and the path-suffixed location", async () => {
    const base = await start("/mcp");
    for (const p of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const res = await fetch(base + p);
      expect(res.status, p).toBe(200);
      expect(await res.json(), p).toMatchObject({ resource: `${base}/mcp`, authorization_servers: [base] });
    }
    expect((await fetch(`${base}/.well-known/oauth-protected-resource/other`)).status).toBe(404);
  });

  it("the document the 401 points at names the URL that was called", async () => {
    const url = `${await start("/mcp")}/mcp`;
    const res = await fetch(url, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    const pointer = /resource_metadata="([^"]+)"/.exec(res.headers.get("www-authenticate") ?? "")![1];
    expect((await (await fetch(pointer)).json()).resource).toBe(url);
  });

  it("the MCP SDK client discovers it from the server URL alone", async () => {
    const url = `${await start("/mcp")}/mcp`;
    expect((await discoverOAuthProtectedResourceMetadata(url)).resource).toBe(url);
  });

  it("a server mounted at / advertises the bare base URL", async () => {
    const base = await start("/");
    expect((await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json()).resource).toBe(base);
  });
});
