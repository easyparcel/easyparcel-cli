import { Command } from "commander";
import { OPERATIONS, getOperation, mcpToolName, GROUP_SUMMARY, prerequisitesOf, cliCommand, targetScope, endpointLabel } from "../operations";
import type { Operation } from "../operations/types";
import { ExitCode as Codes } from "../core/errors";
import { getContext } from "../core/context";
import { addGlobalOptions } from "./global";
import { printJson } from "../core/output";
import { CliError, ExitCode } from "../core/errors";

/** The prerequisite edges as `ep describe` prints them (with the CLI command of each source). */
export function describePrerequisites(op: Operation): Array<Record<string, unknown>> {
  return prerequisitesOf(op).map((e) => ({
    param: e.param,
    from: e.from,
    from_command: cliCommand(e.from),
    from_mcp_tool: getOperation(e.from) ? mcpToolName(getOperation(e.from)!) : null,
    field: e.field ?? null,
    when: e.when ?? null,
    note: e.note ?? null,
  }));
}

/** The documented exit codes, for scripts and agents. */
export const EXIT_CODES: Record<string, string> = {
  [Codes.OK]: "ok",
  [Codes.GENERIC]: "unexpected error",
  [Codes.USAGE]: "usage error (bad flag, missing --data, target needed)",
  [Codes.AUTH]: "not signed in / token rejected (401)",
  [Codes.NOT_FOUND]: "not found (404)",
  [Codes.VALIDATION]: "bad input (400)",
  [Codes.RATE_LIMITED]: "rate limited (429)",
  [Codes.ITEM_ERRORS]: "batch item errors (--fail-on-item-error)",
  [Codes.NETWORK]: "network error / timeout",
  [Codes.FORBIDDEN]: "signed in but not allowed (403: scope, owner-only or another account)",
};

/**
 * Machine-readable catalog so AI agents can introspect every operation,
 * its endpoint, whether it mutates, and its request-body JSON Schema.
 */
export function registerDescribe(program: Command): void {
  const d = program
    .command("describe")
    .alias("schema")
    .argument("[operation]", "Operation id or command (e.g. shipment.quote, quote)")
    .description("List all operations, or print one operation's schema (machine-readable)")
    .action((operation?: string) => {
      const ctx = getContext();
      if (!operation) {
        printJson({
          api_version: ctx.apiVersion,
          base_url: ctx.baseUrl,
          org_api_base_url: ctx.orgApiBaseUrl,
          groups: GROUP_SUMMARY,
          exit_codes: EXIT_CODES,
          operations: OPERATIONS.map((o) => ({
            id: o.id,
            group: o.group,
            command: o.command,
            top_level_alias: o.topLevelAlias ?? null,
            host: o.host ?? "api",
            method: o.method,
            path: o.path,
            mutating: Boolean(o.mutating),
            body: o.body,
            body_required: Boolean(o.bodyRequired),
            paginated: Boolean(o.pagination),
            summary: o.summary,
            mcp_tool: mcpToolName(o),
            target: targetScope(o) ?? null,
            prerequisites: describePrerequisites(o),
          })),
        });
        return;
      }
      const op = getOperation(operation);
      if (!op) {
        throw new CliError(`Unknown operation '${operation}'. Run 'ep describe' to list them.`, ExitCode.USAGE);
      }
      printJson({
        id: op.id,
        group: op.group,
        command: op.command,
        aliases: op.aliases ?? [],
        top_level_alias: op.topLevelAlias ?? null,
        host: op.host ?? "api",
        method: op.method,
        path: op.path,
        endpoint: endpointLabel(op),
        mutating: Boolean(op.mutating),
        body: op.body,
        body_required: Boolean(op.bodyRequired),
        paginated: Boolean(op.pagination),
        summary: op.summary,
        description: op.description ?? null,
        doc_note: op.docNote ?? null,
        schema: op.schema ?? null,
        example: op.example ?? null,
        examples: op.examples ?? [],
        mcp_tool: mcpToolName(op),
        target: targetScope(op) ?? null,
        prerequisites: describePrerequisites(op),
        provides: op.provides ?? [],
      });
    });

  addGlobalOptions(d);
}
