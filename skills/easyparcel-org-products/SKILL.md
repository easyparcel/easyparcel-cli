---
name: easyparcel-org-products
description: Manage an EasyParcel organization's products with the `ep` CLI — AI Agent (agents, knowledge bases, test chat, conversations), WhatsApp (sending numbers, templates, template and free-form sends, history), Email (quota, templates, contacts, sending, statistics) and Workflow (drafts, replays, runs, switching a workflow off). Use when the user asks about their EasyParcel AI agent, WhatsApp Blaster, email campaigns or automation workflows.
---

# EasyParcel CLI — Organization products (AI Agent, WhatsApp, Email, Workflow)

Read `easyparcel-shared` first (sign-in, `--data`, output, exit codes).

These products belong to an **organization**, not to a shipping account. Every command here
needs one:
```
ep org list                         # ORG_ID REF NAME ROLE WHATSAPP AI_AGENT
ep org use ABCDEF                   # default for this profile, or pass --organization <id|ref> per call
```
It is sent as `X-Organization-Id`. Your default shipping account is not sent to these APIs.
MCP: call `ep_organization_list`, then pass `organization_id` on every tool below.

The APIs live on `https://app.easyparcel.com/open-api/<product>/v1` (override with
`--org-api-base-url`, `EASYPARCEL_ORG_API_BASE_URL` or `ep config set org_api_base_url <url>`).
Ids in a path (`agent_id`, `template_id`, `workflow_id`, …) and list filters (`page`, `limit`,
`status`, dates) go in `--data` like any other field; the CLI puts them in the right place.
Writes are marked MUTATING: preview them with `--dry-run`. CRM and Accounting have no API yet.

Each command's `--help` lists where its ids come from ("Before you call this"); `ep describe <id>`
gives the schema.

## AI Agent (`ep ai-agent …`)
```
ep ai-agent usage                                     # limits; amounts named credits are RM (portal: x1,000 AI tokens)
ep ai-agent list                                      # agents[].id
ep ai-agent get --data '{"agent_id":42}'              # config; the instructions text is never returned
ep ai-agent create --data '{"name":"Support bot","system_prompt":"…","knowledge_base_id":7}'
ep ai-agent update --data '{"agent_id":42,"system_prompt":"…","publish":true}'
ep ai-agent test-chat --data '{"agent_id":42,"message":"How long does delivery take?"}'
ep ai-agent activate|pause --data '{"agent_id":42}'
ep ai-agent kb-list | kb-get | kb-create
ep ai-agent doc-upload --data '{"kb_id":7,"file_name":"faq.md","file_base64":"<base64>"}'
ep ai-agent doc-get --data '{"kb_id":7,"doc_id":91}'  # poll until status is "ready"
ep ai-agent conversation-list --data '{"status":"handoff"}'
ep ai-agent conversation-messages | conversation-reply | conversation-handoff | conversation-resume
```
- Unknown agent fields are ignored without an error: read the agent back to confirm.
- `update` is staged until published: pass `"publish": true`, or run `activate` after.
- `test-chat` spends AI tokens; reuse the returned `session_id` to continue a conversation.
- `conversation-reply` reaches the customer and cannot be recalled (`"type":"note"` is a private note).

## WhatsApp (`ep whatsapp …`)
```
ep whatsapp info                                      # sending_numbers[].id = sender_number_id (CONNECTED only)
ep whatsapp usage | numbers
ep whatsapp template-list --data '{"status":"APPROVED"}'
ep whatsapp template-create --data '{"name":"order_update","language":"en","category":"UTILITY","body":"Hi {{1}}","examples":["Aisyah"]}'
ep whatsapp send-template --dry-run --data '{"template_name":"order_update","recipients":["+60123456789"],"template_variables":{"1":"Aisyah"}}'
ep whatsapp send-text --data '{"to":"+60123456789","text":"Thanks!"}'   # only inside the 24-hour window
ep whatsapp history --data '{"date_from":"2026-11-01","date_to":"2026-11-30"}'
ep whatsapp batch-list | batch-get --data '{"batch_id":55}'
ep whatsapp conversation-list | conversation-messages --data '{"conversation_id":318}'
ep whatsapp message-stats --data '{"date_from":"2026-11-01","date_to":"2026-11-30"}'
```
- Only APPROVED templates can be sent; a new template is reviewed by WhatsApp (minutes to a day).
- A send answers 200 when QUEUED, not delivered: follow it with `history`. Skipped recipients are listed in `skipped`.
- Creating templates needs an organization owner or admin and the `whatsapp:write` scope.

## Email (`ep email …`)
```
ep email usage
ep email template-list                                # templates[].id, templates[].template_invoke_name
ep email template-get --data '{"template_id":12}'
ep email template-create --data '{"name":"Order shipped","subject":"Your order shipped","html_content":"<p>Hi {{name}}</p>"}'
ep email template-update --data '{"template_id":12,"subject":"…"}'
ep email contact-list | contact-create --data '{"email":"a@example.com","name":"A"}' | contact-group-list
ep email send --dry-run --data '{"from":"news@shop.example","to":["a@example.com"],"subject":"Hi","html":"<p>Hi</p>"}'
ep email send-template --data '{"template_invoke_name":"<from template-get>","template_id":12,"to":["a@example.com"],"vars":{"name":["A"]}}'
ep email send-history | stats-summary --data '{"date_from":"2026-11-01","date_to":"2026-11-30"}'
```
- Sends count against the monthly quota; the sender domain must be verified in the portal.
- A new template is a draft: it has a `template_invoke_name` only once synced (portal, or
  `ep api POST open-api/email/v1/templates/<id>/sync`).
- CRM audiences are refused (403 `CRM_AUDIENCE_NOT_AVAILABLE`): those campaigns are sent from the portal.

## Workflow (`ep workflow …`)
```
ep workflow catalogue                                 # triggers, conditions, actions, limits
ep workflow list | get --data '{"workflow_id":12}'    # get → draft_revision, live_version
ep workflow create --data '{"name":"Tag repeat buyers","module":"order"}'
ep workflow save-draft --data '{"workflow_id":12,"base_revision":3,"definition":{…}}'
ep workflow replay --data '{"workflow_id":12}'        # dry run on recent events; changes nothing
ep workflow run-list --data '{"status":"failed"}'     # next_cursor → cursor for older runs
ep workflow run-get --data '{"run_id":345}'
ep workflow disable --data '{"workflow_id":12}'       # switch a live workflow off
```
- Publishing and enabling a workflow are done by a person in the portal; the API cannot.
- `save-draft` needs the `base_revision` you read, so a stale edit is refused instead of overwriting.

## Anything else
Every other route of these APIs is reachable raw, on the same host and headers:
```
ep api GET open-api/waba/v1/blocklist
ep api GET open-api/ai-agent/v1 --no-auth             # each API's index: every route, with examples
```
