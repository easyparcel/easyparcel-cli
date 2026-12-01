import { type JSONSchema, type Operation, arr, bool, num, obj, str } from "./types";

// EasyParcel AI Agent, organization API v1 (open-api/ai-agent/v1 on org_api_base_url). Paths and
// fields follow the API's own reference: GET <org_api_base_url>/open-api/ai-agent/v1/docs.md.
// Buying AI tokens is not part of the API.

const PREFIX = "open-api/ai-agent/v1";

/** What every AI Agent operation shares: the organization API host, acting on an organization. */
const aiAgent = { group: "ai-agent", host: "org", scope: "organization" } as const;

const page = { page: num("Page, from 1"), limit: num("Rows per page") };

/** The agent fields the API applies (it ignores any other field without an error). */
const agentFields: Record<string, JSONSchema> = {
  name: str(),
  description: str(),
  language: str(),
  system_prompt: str("The agent's instructions. Write-only: a read-back shows `instructions.version` and `length`, never the text"),
  model_tier: { ...str(), enum: ["lite", "standard", "pro"] },
  backup_model_tier: { ...str(), enum: ["lite", "standard", "pro"] },
  reply_style: { ...str(), enum: ["precise", "balanced", "friendly"] },
  reply_length: { ...str(), enum: ["short", "normal", "detailed"] },
  memory_retention: { ...str(), enum: ["conversation", "24h", "7d", "30d"] },
  max_history_turns: num("1-100"),
  welcome_message: str(),
  fallback_message: str(),
  suggested_questions: arr(str()),
  knowledge_base_id: num("ONE knowledge base per agent"),
  llm_config: obj({}),
  tools_config: obj({}),
  retrieval_config: obj({}),
  handoff_config: obj({}),
  safety_config: obj({}),
  persona_config: obj({ style: str(), note: str(), rules: arr(str()), notes: str() }),
  template_id: num(),
};

const FIELDS_NOTE = "Fields the API does not know are ignored without an error: read the agent back to confirm what was applied.";

const agentIdEdge = { param: "agent_id", from: "ai-agent.list", field: "agents[].id" } as const;
const kbIdEdge = { param: "kb_id", from: "ai-agent.kb-list", field: "[].id" } as const;
const conversationIdEdge = { param: "conversation_id", from: "ai-agent.conversation-list", field: "conversations[].id" } as const;

/** POST {prefix}/agents/{agent_id}/<action>, a mutating call whose only field is the agent id. */
function agentAction(command: string, summary: string, description?: string): Operation {
  return {
    ...aiAgent,
    id: `ai-agent.${command}`,
    command,
    summary,
    ...(description ? { description } : {}),
    method: "POST",
    path: `${PREFIX}/agents/{agent_id}/${command}`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj({ agent_id: num("Agent id") }, ["agent_id"]),
    example: { agent_id: 42 },
    prerequisites: [agentIdEdge],
  };
}

/** POST {prefix}/conversations/{conversation_id}/<action>, a mutating call on one conversation. */
function conversationAction(action: string, summary: string): Operation {
  return {
    ...aiAgent,
    id: `ai-agent.conversation-${action}`,
    command: `conversation-${action}`,
    summary,
    method: "POST",
    path: `${PREFIX}/conversations/{conversation_id}/${action}`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj({ conversation_id: num("Conversation id") }, ["conversation_id"]),
    example: { conversation_id: 318 },
    prerequisites: [conversationIdEdge],
  };
}

export const aiAgentOperations: Operation[] = [
  {
    ...aiAgent,
    id: "ai-agent.usage",
    command: "usage",
    summary: "AI Agent plan limits and this period's usage",
    description:
      "Check it before a bulk job. Amounts named `credits` are in RM (the portal shows 1 as 1,000 AI tokens); " +
      "test chat stops only when both `credits` and `purchased_credits.balance` are used up.",
    method: "GET",
    path: `${PREFIX}/usage`,
    body: "none",
    examples: ["ep ai-agent usage --organization ABCDEF"],
  },
  {
    ...aiAgent,
    id: "ai-agent.list",
    command: "list",
    summary: "List the organization's AI agents",
    method: "GET",
    path: `${PREFIX}/agents`,
    body: "json",
    queryParams: "all",
    schema: obj({ status: { ...str(), enum: ["active", "paused", "draft"] }, ...page }),
    example: { status: "active" },
    examples: ["ep ai-agent list", `ep ai-agent list --data '{"status":"active"}'`],
    provides: ["agents[].id"],
  },
  {
    ...aiAgent,
    id: "ai-agent.get",
    command: "get",
    summary: "Get one agent's configuration (the instructions text is never returned)",
    method: "GET",
    path: `${PREFIX}/agents/{agent_id}`,
    body: "json",
    bodyRequired: true,
    queryParams: "all",
    schema: obj({ agent_id: num("Agent id") }, ["agent_id"]),
    example: { agent_id: 42 },
    prerequisites: [agentIdEdge],
  },
  {
    ...aiAgent,
    id: "ai-agent.create",
    command: "create",
    summary: "Create an AI agent (a draft)",
    description: `Only \`name\` is required. ${FIELDS_NOTE} Put it live with \`ep ai-agent activate\`.`,
    method: "POST",
    path: `${PREFIX}/agents`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj(agentFields, ["name"]),
    example: { name: "Support bot", system_prompt: "Answer shipping questions from the knowledge base only.", model_tier: "standard", knowledge_base_id: 7 },
    prerequisites: [{ param: "knowledge_base_id", from: "ai-agent.kb-list", field: "[].id" }],
    provides: ["id"],
  },
  {
    ...aiAgent,
    id: "ai-agent.update",
    command: "update",
    summary: "Change an AI agent",
    description:
      `Send only the fields you change. ${FIELDS_NOTE} The change is staged: a running agent keeps its old ` +
      "configuration until it is published. Pass `publish: true` to apply it at once, or run `ep ai-agent activate` afterwards.",
    method: "PUT",
    path: `${PREFIX}/agents/{agent_id}`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    queryParams: ["publish"],
    schema: obj({ agent_id: num("Agent id"), publish: bool("Apply the change to the running agent now"), ...agentFields }, ["agent_id"]),
    example: { agent_id: 42, system_prompt: "Be concise. Escalate refunds to a human.", publish: true },
    prerequisites: [agentIdEdge, { param: "knowledge_base_id", from: "ai-agent.kb-list", field: "[].id" }],
  },
  agentAction("activate", "Put an AI agent live on its connected channels"),
  agentAction("pause", "Stop an AI agent answering, without deleting it or its channels"),
  {
    ...aiAgent,
    id: "ai-agent.test-chat",
    command: "test-chat",
    summary: "Ask an agent a question without involving a real customer",
    description:
      "Spends AI tokens. Pass the returned `session_id` back to continue the same conversation. A message stopped by " +
      "input moderation still answers 200, with `blocked: true` and `blocked_reason`.",
    method: "POST",
    path: `${PREFIX}/agents/{agent_id}/test-chat`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj(
      {
        agent_id: num("Agent id"),
        message: str("The question (optional when an image is sent)"),
        image: str("data: URI or public http(s) URL; JPEG/PNG/WebP/GIF under 5 MB"),
        session_id: str("session_id of an earlier answer, to continue that conversation"),
        config_override: obj({}),
      },
      ["agent_id"],
    ),
    example: { agent_id: 42, message: "How long does delivery take?" },
    prerequisites: [agentIdEdge],
    provides: ["session_id"],
  },
  {
    ...aiAgent,
    id: "ai-agent.channels",
    command: "channels",
    summary: "Channels connected to an agent (WhatsApp, Telegram, Messenger, Instagram, Lark, website widget)",
    method: "GET",
    path: `${PREFIX}/agents/{agent_id}/channels`,
    body: "json",
    bodyRequired: true,
    queryParams: "all",
    schema: obj({ agent_id: num("Agent id") }, ["agent_id"]),
    example: { agent_id: 42 },
    prerequisites: [agentIdEdge],
  },
  {
    ...aiAgent,
    id: "ai-agent.kb-list",
    command: "kb-list",
    summary: "List knowledge bases",
    method: "GET",
    path: `${PREFIX}/knowledge-bases`,
    body: "none",
    provides: ["[].id"],
  },
  {
    ...aiAgent,
    id: "ai-agent.kb-get",
    command: "kb-get",
    summary: "Get one knowledge base, with its documents",
    method: "GET",
    path: `${PREFIX}/knowledge-bases/{kb_id}`,
    body: "json",
    bodyRequired: true,
    queryParams: "all",
    schema: obj({ kb_id: num("Knowledge base id") }, ["kb_id"]),
    example: { kb_id: 7 },
    prerequisites: [kbIdEdge],
    provides: ["documents[].id"],
  },
  {
    ...aiAgent,
    id: "ai-agent.kb-create",
    command: "kb-create",
    summary: "Create a knowledge base",
    method: "POST",
    path: `${PREFIX}/knowledge-bases`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj({ name: str(), description: str() }, ["name"]),
    example: { name: "Shipping FAQ" },
    provides: ["id"],
  },
  {
    ...aiAgent,
    id: "ai-agent.doc-upload",
    command: "doc-upload",
    summary: "Upload a document to a knowledge base (JSON with base64 content)",
    description:
      "Max 10 MB decoded; md, txt, csv, docx, pdf, png, jpg, jpeg, webp (prefer md). Ingestion is asynchronous: " +
      "poll `ep ai-agent doc-get` until `status` is \"ready\" (or \"failed\", with `error_message`).",
    method: "POST",
    path: `${PREFIX}/knowledge-bases/{kb_id}/documents`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj(
      { kb_id: num("Knowledge base id"), file_name: str('e.g. "faq.md"'), file_base64: str("The file, base64-encoded") },
      ["kb_id", "file_name", "file_base64"],
    ),
    example: { kb_id: 7, file_name: "faq.md", file_base64: "IyBGQVEK" },
    prerequisites: [kbIdEdge],
    provides: ["id"],
  },
  {
    ...aiAgent,
    id: "ai-agent.doc-get",
    command: "doc-get",
    summary: "Get one knowledge-base document and its ingestion status",
    method: "GET",
    path: `${PREFIX}/knowledge-bases/{kb_id}/documents/{doc_id}`,
    body: "json",
    bodyRequired: true,
    queryParams: "all",
    schema: obj({ kb_id: num("Knowledge base id"), doc_id: num("Document id") }, ["kb_id", "doc_id"]),
    example: { kb_id: 7, doc_id: 91 },
    prerequisites: [
      kbIdEdge,
      { param: "doc_id", from: "ai-agent.kb-get", field: "documents[].id" },
      { param: "doc_id", from: "ai-agent.doc-upload", field: "id", when: "just uploaded" },
    ],
  },
  {
    ...aiAgent,
    id: "ai-agent.conversation-list",
    command: "conversation-list",
    summary: "List AI agent conversations across channels",
    method: "GET",
    path: `${PREFIX}/conversations`,
    body: "json",
    queryParams: "all",
    schema: obj({
      agent_id: num("Only this agent's conversations"),
      status: { ...str(), enum: ["active", "handoff", "closed"] },
      search: str(),
      ...page,
    }),
    example: { status: "handoff", limit: 20 },
    prerequisites: [{ ...agentIdEdge, when: "filtering by agent" }],
    provides: ["conversations[].id"],
  },
  {
    ...aiAgent,
    id: "ai-agent.conversation-messages",
    command: "conversation-messages",
    summary: "Messages in one conversation, newest first",
    method: "GET",
    path: `${PREFIX}/conversations/{conversation_id}/messages`,
    body: "json",
    bodyRequired: true,
    queryParams: "all",
    schema: obj({ conversation_id: num("Conversation id"), ...page }, ["conversation_id"]),
    example: { conversation_id: 318 },
    prerequisites: [conversationIdEdge],
  },
  {
    ...aiAgent,
    id: "ai-agent.conversation-reply",
    command: "conversation-reply",
    summary: "Reply to the customer as a human agent",
    description: "The customer sees it, and it cannot be recalled. `type: \"note\"` adds an internal note instead.",
    method: "POST",
    path: `${PREFIX}/conversations/{conversation_id}/reply`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj(
      { conversation_id: num("Conversation id"), text: str(), type: { ...str(), enum: ["reply", "note"] }, attachments: arr(obj({})) },
      ["conversation_id", "text"],
    ),
    example: { conversation_id: 318, text: "Your parcel is out for delivery today." },
    prerequisites: [conversationIdEdge],
  },
  conversationAction("handoff", "Take a conversation over from the agent (the AI stops answering until resumed)"),
  conversationAction("resume", "Hand a conversation back to the agent"),
];
