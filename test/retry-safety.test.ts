import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A real HTTP server and the real request code: only the waiting between attempts is skipped.
vi.mock("../src/core/http", async (original) => ({
  ...(await original<typeof import("../src/core/http")>()),
  sleep: vi.fn(async () => undefined),
}));

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { sleep } from "../src/core/http";
import { apiRequest } from "../src/core/client";
import { ExitCode } from "../src/core/errors";
import { executeOperation } from "../src/cli/run";
import { buildServer } from "../src/mcp/server";
import { OPERATIONS as operations } from "../src/operations";
import { buildContext, type RuntimeContext } from "../src/core/context";

type Reply = (req: http.IncomingMessage, res: http.ServerResponse) => void;

let server: http.Server;
let base = "";
let replies: Reply[] = [];
let received: string[] = [];

const silent: Reply = () => undefined;
const drop: Reply = (req) => req.socket.destroy();
const dropMidAnswer: Reply = (req, res) => {
  res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "500" });
  res.write('{"status_code":200,');
  setTimeout(() => req.socket.destroy(), 10);
};
const ok: Reply = (_req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ status_code: 200, message: "success", data: {} }));
};
const limited = (retryAfter?: string): Reply => (_req, res) => {
  res.writeHead(429, { "Content-Type": "application/json", ...(retryAfter ? { "Retry-After": retryAfter } : {}) });
  res.end(JSON.stringify({ status_code: 429, message: "Too Many Requests" }));
};

/** The nth request gets the nth reply; the last reply repeats. */
function serve(...list: Reply[]): void {
  replies = list;
}

function ctx(over: Partial<RuntimeContext> = {}): RuntimeContext {
  return {
    config: { base_url: base, api_version: "2026-03", default_profile: "default" },
    baseUrl: base,
    apiVersion: "2026-03",
    profile: "default",
    format: "json",
    formatExplicit: false,
    dryRun: false,
    color: false,
    quiet: true,
    verbose: false,
    dataOnly: false,
    failOnItemError: false,
    timeoutMs: 80,
    retries: 2,
    page: { all: false, delayMs: 0 },
    ...over,
  };
}

beforeAll(async () => {
  buildContext({ quiet: true });
  server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      received.push(`${req.method} ${req.url}`);
      (replies[received.length - 1] ?? replies[replies.length - 1])(req, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  received = [];
  vi.mocked(sleep).mockClear();
});

const run = (id: string, c = ctx()) =>
  executeOperation(c, operations.find((o) => o.id === id)!, { body: {}, accessToken: "t" });
const writes = operations.filter((o) => o.mutating).map((o) => o.id);

describe("a write is never sent twice when the outcome is unknown", () => {
  it("covers every booking, cancellation and e-invoice operation", () => {
    expect(writes.sort()).toEqual(["einvoice.submit", "ondemand.cancel", "ondemand.order", "shipment.cancel", "shipment.submit"]);
  });

  for (const id of writes) {
    it(`${id}: sent once when the API does not answer in time`, async () => {
      serve(silent);
      await expect(run(id)).rejects.toMatchObject({ exitCode: ExitCode.NETWORK });
      expect(received).toHaveLength(1);
    });
  }

  it("sent once when the connection drops before or during the answer", async () => {
    serve(drop);
    await expect(run("shipment.submit")).rejects.toMatchObject({ exitCode: ExitCode.NETWORK });
    expect(received).toHaveLength(1);

    received = [];
    serve(dropMidAnswer);
    await expect(run("shipment.submit")).rejects.toMatchObject({ exitCode: ExitCode.NETWORK });
    expect(received).toHaveLength(1);
  });

  it("says that it may have gone through and was not sent again", async () => {
    serve(silent);
    await expect(run("shipment.submit")).rejects.toThrow(/may or may not have gone through.*not sent again/i);
  });

  it("a raw POST counts as a write, a raw GET does not", async () => {
    serve(silent);
    await expect(apiRequest(ctx(), { method: "POST", path: "shipment/submit", accessToken: "t" })).rejects.toThrow();
    expect(received).toHaveLength(1);
    received = [];
    await expect(apiRequest(ctx(), { method: "GET", path: "wallet", accessToken: "t" })).rejects.toThrow();
    expect(received).toHaveLength(3);
  });
});

describe("retries that are safe still happen", () => {
  it("a read is retried after a timeout, POST or not", async () => {
    serve(silent, ok);
    expect((await run("shipment.quote")).status_code).toBe(200);
    expect(received).toHaveLength(2);
  });

  it("a write is retried when the connection was refused, and is not called uncertain", async () => {
    const closed = http.createServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    const error = await run("shipment.submit", ctx({ baseUrl: `http://127.0.0.1:${port}` })).catch((e: Error) => e);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect((error as Error).message).not.toMatch(/may or may not/i);
  });

  it("a write is retried after a short rate limit, which the API refused without acting on", async () => {
    serve(limited("2"), ok);
    expect((await run("shipment.submit")).status_code).toBe(200);
    expect(received).toHaveLength(2);
    expect(sleep).toHaveBeenCalledWith(2000);
  });
});

describe("a long rate limit is reported, not waited out", () => {
  it("returns the 429 at once when Retry-After is hours", async () => {
    serve(limited("32560"));
    const env = await run("shipment.list");
    expect(env.status_code).toBe(429);
    expect(received).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("waits at most a minute in total", async () => {
    serve(limited("40"));
    const env = await run("shipment.list");
    expect(env.status_code).toBe(429);
    expect(received).toHaveLength(2);
    expect(vi.mocked(sleep).mock.calls).toEqual([[40_000]]);
  });

  it("without Retry-After it backs off briefly, as before", async () => {
    serve(limited());
    expect((await run("shipment.list")).status_code).toBe(429);
    expect(vi.mocked(sleep).mock.calls).toEqual([[1000], [2000]]);
  });
});

describe("what an MCP client sees", () => {
  async function call(name: string) {
    const mcp = buildServer("t", { execute: (_ctx, op, input) => executeOperation(ctx(), op, input) });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcp.connect(a), client.connect(b)]);
    const result = await client.callTool({ name, arguments: {} });
    await client.close();
    return { isError: result.isError, text: (result.content as { text: string }[])[0].text };
  }

  it("when to try again after a rate limit", async () => {
    serve(limited("32560"));
    const { isError, text } = await call("ep_shipment_list");
    expect(isError).toBe(true);
    expect(text).toMatch(/try again in about 9 hours/i);
  });

  it("that an unanswered booking is uncertain", async () => {
    serve(silent);
    const { isError, text } = await call("ep_shipment_submit");
    expect(isError).toBe(true);
    expect(text).toMatch(/may or may not have gone through/i);
    expect(received).toHaveLength(1);
  });
});
