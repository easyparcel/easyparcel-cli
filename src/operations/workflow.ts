import { type Operation, num, obj, str } from "./types";

// EasyParcel Plus Workflow, organization API v1 (open-api/workflow/v1 on org_api_base_url). Paths
// and fields follow the API's own reference: GET <org_api_base_url>/open-api/workflow/v1/docs.md.
// Publishing and enabling a workflow are not in the API: a person puts a workflow live in the portal.

const PREFIX = "open-api/workflow/v1";

/** What every Workflow operation shares: the organization API host, acting on an organization. */
const workflow = { group: "workflow", host: "org", scope: "organization" } as const;

const workflowIdEdge = { param: "workflow_id", from: "workflow.list", field: "[].id" } as const;

export const workflowOperations: Operation[] = [
  {
    ...workflow,
    id: "workflow.catalogue",
    command: "catalogue",
    summary: "Triggers, conditions and actions a workflow can use, and the limits of one definition",
    method: "GET",
    path: `${PREFIX}/catalogue`,
    body: "none",
  },
  {
    ...workflow,
    id: "workflow.list",
    command: "list",
    summary: "List the organization's workflows",
    method: "GET",
    path: `${PREFIX}/workflows`,
    body: "none",
    examples: ["ep workflow list --organization ABCDEF"],
    provides: ["[].id"],
  },
  {
    ...workflow,
    id: "workflow.get",
    command: "get",
    summary: "Get one workflow, with its draft and live version",
    method: "GET",
    path: `${PREFIX}/workflows/{workflow_id}`,
    body: "json",
    bodyRequired: true,
    queryParams: "all",
    schema: obj({ workflow_id: num("Workflow id") }, ["workflow_id"]),
    example: { workflow_id: 12 },
    prerequisites: [workflowIdEdge],
    provides: ["draft_revision", "live_version"],
  },
  {
    ...workflow,
    id: "workflow.create",
    command: "create",
    summary: "Create a workflow (a draft)",
    description:
      "The new workflow is a draft and does nothing until a person publishes and enables it in the portal. " +
      "Pass a `definition` (see `ep workflow catalogue`) or start from a blank one.",
    method: "POST",
    path: `${PREFIX}/workflows`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj(
      {
        name: str("Up to 120 characters"),
        module: { ...str("What the workflow reacts to"), enum: ["order", "shipment"] },
        definition: obj({}),
      },
      ["name", "module"],
    ),
    example: { name: "Tag repeat buyers", module: "order" },
    prerequisites: [{ param: "definition", from: "workflow.catalogue", note: "The triggers, conditions and actions a definition may use." }],
    provides: ["id"],
  },
  {
    ...workflow,
    id: "workflow.save-draft",
    command: "save-draft",
    summary: "Save a workflow's draft",
    description:
      "Send the `base_revision` you read (`draft_revision` from `ep workflow get`), so a stale edit is refused instead of " +
      "overwriting someone else's. The answer lists the definition's `errors`; the draft goes live only when a person publishes it in the portal.",
    method: "PUT",
    path: `${PREFIX}/workflows/{workflow_id}/draft`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj(
      {
        workflow_id: num("Workflow id"),
        base_revision: num("The draft revision you edited"),
        definition: obj({}),
      },
      ["workflow_id", "base_revision", "definition"],
    ),
    example: { workflow_id: 12, base_revision: 3, definition: { name: "Tag repeat buyers", module: "order" } },
    prerequisites: [workflowIdEdge, { param: "base_revision", from: "workflow.get", field: "draft_revision" }],
  },
  {
    ...workflow,
    id: "workflow.replay",
    command: "replay",
    summary: "Dry-run a workflow against recent events: what it would have done",
    description:
      "Changes nothing. Without `version` it replays the draft (or the live version when there is no draft). " +
      "The organization role still needs the workflow edit permission, as in the portal.",
    method: "POST",
    path: `${PREFIX}/workflows/{workflow_id}/replay`,
    body: "json",
    bodyRequired: true,
    schema: obj({ workflow_id: num("Workflow id"), version: num("Published version to replay") }, ["workflow_id"]),
    example: { workflow_id: 12, version: 2 },
    prerequisites: [workflowIdEdge, { param: "version", from: "workflow.get", field: "live_version", when: "replaying a published version" }],
  },
  {
    ...workflow,
    id: "workflow.run-list",
    command: "run-list",
    summary: "The organization's workflow runs, newest first",
    description: "Pass the answer's `next_cursor` as `cursor` for the next (older) page.",
    method: "GET",
    path: `${PREFIX}/runs`,
    body: "json",
    queryParams: "all",
    schema: obj({
      status: { ...str(), enum: ["queued", "running", "waiting", "succeeded", "failed", "cancelled"] },
      workflow_id: num("Only this workflow's runs"),
      cursor: str("next_cursor of the previous page"),
      limit: num(),
    }),
    example: { status: "failed", limit: 20 },
    prerequisites: [{ ...workflowIdEdge, when: "filtering by workflow" }],
    provides: ["items[].id", "next_cursor"],
  },
  {
    ...workflow,
    id: "workflow.run-get",
    command: "run-get",
    summary: "Get one workflow run, step by step",
    method: "GET",
    path: `${PREFIX}/runs/{run_id}`,
    body: "json",
    bodyRequired: true,
    queryParams: "all",
    schema: obj({ run_id: num("Run id") }, ["run_id"]),
    example: { run_id: 345 },
    prerequisites: [{ param: "run_id", from: "workflow.run-list", field: "items[].id" }],
  },
  {
    ...workflow,
    id: "workflow.disable",
    command: "disable",
    summary: "Switch a live workflow off",
    description: "Stops the workflow from running. Switching it on again is done in the portal.",
    method: "POST",
    path: `${PREFIX}/workflows/{workflow_id}/disable`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj({ workflow_id: num("Workflow id") }, ["workflow_id"]),
    example: { workflow_id: 12 },
    prerequisites: [workflowIdEdge],
  },
];
