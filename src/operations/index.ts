import { shipmentOperations } from "./shipment";
import { courierOperations } from "./courier";
import { ondemandOperations } from "./ondemand";
import { accountOperations } from "./account";
import { organizationOperations } from "./organization";
import { einvoiceOperations } from "./einvoice";
import { addressOperations } from "./address";
import { aiAgentOperations } from "./ai-agent";
import { whatsappOperations } from "./whatsapp";
import { emailOperations } from "./email";
import { workflowOperations } from "./workflow";
import { crmOperations } from "./crm";
import { CliError, ExitCode } from "../core/errors";
import type { Operation, OperationGroup, Prerequisite } from "./types";

export * from "./types";

export const OPERATIONS: Operation[] = [
  ...shipmentOperations,
  ...courierOperations,
  ...ondemandOperations,
  ...accountOperations,
  ...organizationOperations,
  ...einvoiceOperations,
  ...addressOperations,
  ...aiAgentOperations,
  ...whatsappOperations,
  ...emailOperations,
  ...workflowOperations,
  ...crmOperations,
];

export const GROUPS: OperationGroup[] = [
  "shipment",
  "courier",
  "ondemand",
  "account",
  "organization",
  "einvoice",
  "address",
  "ai-agent",
  "whatsapp",
  "email",
  "workflow",
  "crm",
];

export const GROUP_SUMMARY: Record<OperationGroup, string> = {
  shipment: "Standard shipping: quote, submit, track, cancel, insurance, parcel categories, AWB PDFs",
  courier: "Courier discovery: list couriers, drop-off points",
  ondemand: "On-demand / same-day delivery (Lalamove, PandaGo, …)",
  account: "Account profile, wallet balances, and the accounts this login can act on",
  organization: "Organizations you belong to",
  einvoice: "Malaysia e-Invoice (LHDN MyInvois)",
  address: "Saved address book (search your receiver addresses)",
  "ai-agent": "AI Agent (organization): agents, knowledge bases, test chat, conversations",
  whatsapp: "WhatsApp (organization): sending numbers, templates, sending, history, conversations",
  email: "Email (organization): quota, templates, contacts, sending, history, statistics",
  workflow: "Workflow (organization): catalogue, drafts, replays, runs, switching a workflow off",
  crm: "CRM (organization): customers, search, orders, notes, tags, saved segments, activity",
};

export function operationsByGroup(group: OperationGroup): Operation[] {
  return OPERATIONS.filter((o) => o.group === group);
}

export function getOperation(id: string): Operation | undefined {
  return OPERATIONS.find((o) => o.id === id || `${o.group}.${o.command}` === id || o.command === id);
}

/** MCP tool name for an operation, e.g. ep_shipment_quote. */
export function mcpToolName(op: Operation): string {
  return `ep_${op.group}_${op.command}`.replace(/-/g, "_");
}

/** The method and path as the docs write them, e.g. "GET /open_api/{version}/wallet". */
export function endpointLabel(op: Operation): string {
  return op.host === "org" ? `${op.method} /${op.path}` : `${op.method} /open_api/{version}/${op.path}`;
}

/** The `{name}` placeholders of a path, e.g. "…/templates/{template_id}" → ["template_id"]. */
export function pathParams(path: string): string[] {
  return [...path.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]);
}

export interface RequestParts {
  path: string;
  body: unknown;
  query?: Record<string, string>;
}

/** A query-string value: booleans as 1 / 0 (what the organization APIs compare against), lists comma-joined. */
function queryValue(v: unknown): string {
  if (typeof v === "boolean") return v ? "1" : "0";
  if (Array.isArray(v)) return v.map(String).join(",");
  if (v && typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/**
 * Split one call's request fields into path, query string and body. Each `{name}` placeholder
 * takes the field of that name (URL-encoded, then dropped from the rest), and the `queryParams`
 * fields go to the query string. An operation with neither gets its input back as the body,
 * untouched. Throws a usage error when a placeholder has no usable value.
 */
export function requestParts(op: Operation, input: unknown): RequestParts {
  const names = pathParams(op.path);
  if (!names.length && !op.queryParams) return { path: op.path, body: input };
  const rest: Record<string, unknown> =
    input && typeof input === "object" && !Array.isArray(input) ? { ...(input as Record<string, unknown>) } : {};
  let path = op.path;
  for (const name of names) {
    const raw = rest[name];
    const value = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
    // A bare "." or ".." would be resolved as a path segment by the URL parser.
    if (!value || /^\.+$/.test(value)) {
      const edge = prerequisitesOf(op).find((e) => e.param === name && e.field);
      const source = edge ? ` It comes from \`${cliCommand(edge.from)}\` (${edge.field}).` : "";
      throw new CliError(
        `'${op.id}' needs ${name}: pass it in the request body, e.g. --data '{"${name}": 12}' (MCP: the ${name} argument).${source}`,
        ExitCode.USAGE,
      );
    }
    path = path.replace(`{${name}}`, encodeURIComponent(value));
    delete rest[name];
  }
  const query: Record<string, string> = {};
  for (const key of op.queryParams === "all" ? Object.keys(rest) : op.queryParams ?? []) {
    if (!(key in rest)) continue;
    const v = rest[key];
    delete rest[key];
    if (v !== undefined && v !== null && v !== "") query[key] = queryValue(v);
  }
  const body = op.body === "none" || op.queryParams === "all" ? undefined : rest;
  return Object.keys(query).length ? { path, body, query } : { path, body };
}

/** The CLI command for an operation id, e.g. "shipment.quote" → "ep shipment quote". */
export function cliCommand(opId: string): string {
  const op = getOperation(opId);
  return op ? `ep ${op.group === "organization" ? "org" : op.group} ${op.command}` : opId;
}

/** The target an operation acts on, or undefined for target-free listings. */
export function targetScope(op: Operation): "account" | "organization" | undefined {
  if (op.target === false) return undefined;
  return op.scope ?? "account";
}

/** Target edge every account-scoped operation shares (identity logins name the account per call). */
const ACCOUNT_EDGE: Prerequisite = {
  param: "account_id",
  from: "account.list",
  field: "[].account_id",
  when: "the login covers all your accounts",
  note: "Pass it as --account <id> (MCP: account_id).",
};

const ORGANIZATION_EDGE: Prerequisite = {
  param: "organization_id",
  from: "organization.list",
  field: "[].organization_id",
  when: "no default organization is set",
  note: "Pass it as --organization <id|ref> (MCP: organization_id).",
};

/** Every prerequisite edge of an operation: its own, then the target edge its scope implies. */
export function prerequisitesOf(op: Operation): Prerequisite[] {
  const own = op.prerequisites ?? [];
  const scope = targetScope(op);
  if (scope === "account") return [...own, ACCOUNT_EDGE];
  if (scope === "organization") return [...own, ORGANIZATION_EDGE];
  return own;
}

/** The leaf name of a param path, e.g. "shipment[].service_id" → "service_id". */
export function paramLeaf(param: string): string {
  const parts = param.replace(/\[\]/g, "").split(".").filter(Boolean);
  return parts[parts.length - 1] ?? param;
}

/** One help line per edge: `shipment[].service_id  ← ep shipment quote  (field)  when …`. */
export function prerequisiteLines(op: Operation): string[] {
  const edges = prerequisitesOf(op);
  if (!edges.length) return [];
  const width = Math.min(28, Math.max(...edges.map((e) => e.param.length)));
  return edges.map((e) => {
    // Without a field the source is a check to run first, not a value to copy.
    let line = e.field ? `${e.param.padEnd(width)}  ← ${cliCommand(e.from)}  (${e.field})` : `${e.param.padEnd(width)}  ← run ${cliCommand(e.from)} first`;
    if (e.when) line += `  when ${e.when}`;
    if (e.note) line += `. ${e.note}`;
    return line;
  });
}

/** The prerequisite sentence appended to an MCP tool description. */
export function mcpPrerequisiteText(op: Operation): string | undefined {
  const edges = prerequisitesOf(op);
  if (!edges.length) return undefined;
  const parts = edges.map((e) => {
    const from = getOperation(e.from);
    const tool = from ? mcpToolName(from) : e.from;
    let t = e.field ? `${e.param} from ${tool} (${e.field})` : `${e.param}: call ${tool} first`;
    if (e.when) t += ` when ${e.when}`;
    return t;
  });
  return `Prerequisites: ${parts.join("; ")}.`;
}
