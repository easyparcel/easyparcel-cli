# EasyParcel CLI

Ship parcels, compare courier rates, track deliveries, and check your wallet — and run your
organization's AI Agent, WhatsApp, Email, Workflow and CRM — straight from your terminal or through
your favourite AI assistant.

`easyparcel-cli` is the command‑line tool for the [EasyParcel](https://easyparcel.com)
Open API (Malaysia & Singapore). It's friendly for people **and** built for AI agents
(ChatGPT/Claude‑style tools), with clean output and a one‑step login.

```bash
ep +rates --from 11950 --to 55100 --weight 1.5    # compare courier prices
ep +track EP123456789                              # where's my parcel?
ep wallet                                          # how much credit do I have?
```

> The command is available under three names — `ep`, `easyparcel`, and `easyparcel-cli` —
> they all do the same thing. We'll use `ep` below.

---

## Install

**With npm (needs [Node.js](https://nodejs.org) 18+):**
```bash
npm install -g @easyparcel/cli
```

**No Node? Download a ready‑to‑run app** from the [Releases page](https://github.com/easyparcel/easyparcel-cli/releases)
— pick your system, then run it directly:
- Windows: `easyparcel-windows-x64.exe`
- macOS (Apple Silicon): `easyparcel-darwin-arm64`
- macOS (Intel): `easyparcel-darwin-x64`
- Linux: `easyparcel-linux-x64`

On macOS/Linux, make it runnable first: `chmod +x easyparcel-*`.

---

## 1. Log in (one step)

```bash
ep login
```
Your browser opens the EasyParcel sign-in page; after you approve, the browser hands the result
back to the CLI on `http://localhost:8788/callback` and you are done. Tokens are saved in your OS
keychain (or a private file where there is none). No app registration, no API keys to copy.
Running `ep login` again while you are signed in only tells you who is signed in; use
`ep login --force` to sign in again (`ep auth login` is the same command).

Prefer the device code? The CLI shows a short code and, on a desktop, opens the approval page
for you (the code stays printed, and `--no-browser` prints it only); on a machine with no
browser (SSH, a server, a container) you approve it from any other device, and the CLI picks
the result up automatically:
```bash
ep login --device
```
The approval page names the computer (`EasyParcel CLI on <host>`); set `EASYPARCEL_DEVICE_NAME`
to show a different label. Only approve codes you started yourself.

Other ways in: `--with-token` checks a personal access token piped on stdin (see section 5),
`--non-interactive` fails instead of waiting for a person.

Check anytime, and sign out (this also revokes the session on the server):
```bash
ep auth status     # Signed in — all accounts; profile default; token expires in 42 min; storage keychain
ep logout
```
On a terminal `ep auth status` prints that one line; piped (or with `--format json`) it prints JSON.

**Have more than one EasyParcel account** (e.g. a Malaysia account in MYR and a Singapore
account in SGD)? Sign in once and choose **All my shipping accounts** on the approval page.
Then list what the login reaches and name the account per command:
```bash
ep account list                                   # ACCOUNT_ID NAME TYPE COUNTRY CURRENCY DEFAULT …
ep +rates --account 123456 --from 049483 --to 018956 --weight 1   # quotes in SGD
ep wallet --account 654321                        # MYR balance
```
Or store a default for this profile, so `--account` is only needed to pick another one:
```bash
ep account use 123456        # ep account use --clear to drop it
```
The account is chosen in this order: `--account` > `EASYPARCEL_ACCOUNT_ID` > the profile
default > none. Organizations (AI Agent, WhatsApp, Email, Workflow, CRM) work the same way: `ep org list`,
`--organization <id|ref>`, `EASYPARCEL_ORGANIZATION_ID`, `ep org use <id|ref>`.
If a command answers *"This login covers all your accounts. Name one…"*, it needs an account.

`--account` is ignored by organization-only commands and `--organization` by account commands
(e.g. `ep wallet`); the CLI warns and says which account answered.

`ep login --all` and `ep auth sync` (one profile per account) still work for a
release, with a deprecation notice; prefer `--account`.

---

## 2. Everyday commands

| What you want | Command |
|---|---|
| Compare courier rates | `ep +rates --from <postcode> --to <postcode> --weight <kg>` |
| Track a parcel | `ep +track <AWB> [<AWB> …]` |
| Wallet balance | `ep wallet` |
| Your account info | `ep account info` |
| Find a saved address | `ep +address "john"` |
| Book a simple parcel | `ep +ship --service-id … --collection-date … --weight … --sender-… --receiver-…` |
| List your shipments | `ep shipments` |
| Parcel categories (for DDP) | `ep shipment parcel-categories` |
| One PDF of consignment notes for several AWBs | `ep shipment bulk-awbs --data '{"awb":["EP…","EP…"]}'` |

Anything that spends credit (booking, cancelling) supports **`--dry-run`** — it shows
exactly what would be sent, without doing it:
```bash
ep shipment submit --dry-run --data @order.json
```

Prefer a table or spreadsheet? Add `--format table` or `--format csv` (default is JSON).
`ep account list`, `ep org list`, `ep wallet` and `ep shipment parcel-categories` already show a
table on a terminal; piped output stays JSON.

When a call fails you get one readable line on stderr, plus a hint when the fix is to fetch a
value first:
```
error: Missing Required Param: The shipment number field is required. (400)
hint: shipment_number comes from `ep shipment list` — run that first.
```
The full JSON error goes to stdout when stdout is not a terminal or you pass `--format json`, so
scripts and agents still get it; `-v` also prints it on stderr.

Not sure what a command needs? Ask the CLI:
```bash
ep --help                 # everything
ep shipment --help        # shipping commands
ep shipment track --help  # incl. "Before you call this": where each id comes from
ep describe               # full machine‑readable list (handy for AI)
```
Ids are never guessed: each command's help lists the values to fetch first, for example
`ep shipment track --help`:
```
Before you call this (fetch these values first, never guess them):
  awb_numbers  ← ep shipment list  ([].awb_number)
  awb_numbers  ← ep shipment submit  ([].shipments[].awb_number)  when just booked
  awb_numbers  ← ep shipment details  ([].shipment_details.awb_number)  when you only have the shipment number
  account_id   ← ep account list  ([].account_id)  when the login covers all your accounts. Pass it as --account <id> (MCP: account_id).
```
The same edges are in `ep describe` (`prerequisites`) and in every MCP tool description.

---

## 3. Organization products: AI Agent, WhatsApp, Email, Workflow, CRM

Your organization's products have their own commands. Each one acts on an organization, so pick
it first:
```bash
ep org list                  # ORG_ID REF NAME ROLE WHATSAPP AI_AGENT
ep org use ABCDEF            # or --organization ABCDEF on each command
```

| What you want | Command |
|---|---|
| AI agents and their usage | `ep ai-agent list`, `ep ai-agent usage` |
| Change an agent and put it live | `ep ai-agent update --data '{"agent_id":42,"system_prompt":"…","publish":true}'` |
| Try an agent without a real customer | `ep ai-agent test-chat --data '{"agent_id":42,"message":"How long does delivery take?"}'` |
| Knowledge bases and documents | `ep ai-agent kb-list`, `ep ai-agent doc-upload`, `ep ai-agent doc-get` |
| Conversations waiting for a person | `ep ai-agent conversation-list --data '{"status":"handoff"}'` |
| WhatsApp numbers, usage, templates | `ep whatsapp info`, `ep whatsapp template-list --data '{"status":"APPROVED"}'` |
| Send a WhatsApp template | `ep whatsapp send-template --data '{"template_name":"order_update","recipients":["+60123456789"]}'` |
| What was sent, and how it went | `ep whatsapp history`, `ep whatsapp batch-list`, `ep whatsapp message-stats` |
| Email usage, templates, contacts | `ep email usage`, `ep email template-list`, `ep email contact-list` |
| Send an email | `ep email send --data @email.json` or `ep email send-template --data @send.json` |
| Email results | `ep email send-history`, `ep email stats-summary --data '{"date_from":"2026-11-01","date_to":"2026-11-30"}'` |
| Workflows and their runs | `ep workflow list`, `ep workflow run-list --data '{"status":"failed"}'` |
| Draft a workflow and try it | `ep workflow create`, `ep workflow save-draft`, `ep workflow replay` |
| Switch a workflow off | `ep workflow disable --data '{"workflow_id":12}'` |
| Find CRM customers | `ep crm search --data '{"q":"aisyah"}'`, `ep crm customer-get --data '{"customer_id":12}'` |
| A customer's orders and notes | `ep crm customer-orders`, `ep crm note-list`, `ep crm note-create` |
| Add or change a customer | `ep crm customer-create --data '{"phone":"+60123456789","name":"Aisyah"}'`, `ep crm customer-update` |
| Tag customers (up to 1,000 per call) | `ep crm tag-assign --data '{"customer_ids":[12,13],"tag_ids":[3]}'`, `ep crm tag-unassign` |
| Tags and saved segments | `ep crm tag-list`, `ep crm tag-create`, `ep crm segment-list`, `ep crm segment-create` |

Ids (`agent_id`, `template_id`, `workflow_id`, `customer_id`, …) and list filters go in `--data` like any other
field. Each command's `--help` says where its ids come from, and `ep describe` lists them all.
Commands that change something or send messages are marked mutating and take `--dry-run`.
CRM lists take `limit` 1-100, and request bodies are limited to 1 MB.

Some things stay in the portal on purpose: buying AI tokens, publishing or enabling a workflow,
approving workflow actions, email or WhatsApp settings, and in CRM switching it on or off, export,
imports, merging and deleting customers. Accounting is not available through the API yet.

These APIs are served from `https://app.easyparcel.com` (`/open-api/ai-agent/v1`, `/open-api/waba/v1`,
`/open-api/email/v1`, `/open-api/workflow/v1`, `/open-api/crm/v1`). Point the CLI elsewhere with `--org-api-base-url`,
`EASYPARCEL_ORG_API_BASE_URL` or `ep config set org_api_base_url <url>`. They receive the
organization as `X-Organization-Id`, but never your default shipping account; an explicit
`--account` on `ep api` is passed on. Anything without a command is reachable raw:
```bash
ep api GET open-api/waba/v1/blocklist
ep api GET open-api/email/v1/templates --query '{"limit":50}'
ep api GET open-api/ai-agent/v1 --no-auth      # an API's own index: every route, with examples
```
Both sign-in methods work here: an `ep login` sign-in, or a personal access token (`epat_…`) created
with the product's scopes: `<product>:read` for reads, plus `<product>:write` to change or send
(`ai_agent`, `whatsapp`, `email`, `workflow`, `crm`). Your organization role still applies: CRM changes
need an Editor or Admin role.

---

## 4. Use it with AI (ChatGPT / Claude / Cursor)

This is what the CLI is really built for. Two ways:

### a) Plug it into an AI assistant as tools (recommended)
Add this to your AI client's MCP config (Claude Desktop, Claude Code, Cursor, …):
```jsonc
{
  "mcpServers": {
    "easyparcel": {
      "command": "npx",
      "args": ["-y", "@easyparcel/cli", "mcp"]
    }
  }
}
```
Restart the app, log in once with `ep login`, and then just chat:
*"Compare rates from 11950 to 55100 for a 1 kg parcel"* — the assistant runs it for you.

With an all-accounts login the assistant first calls **`ep_account_list`** (and
**`ep_organization_list`** for AI Agent, WhatsApp, Email, Workflow and CRM work), then passes **`account_id`**
(or `organization_id`) on each tool call — every tool accepts both. The organization tools
(`ep_ai_agent_*`, `ep_whatsapp_*`, `ep_email_*`, `ep_workflow_*`, `ep_crm_*`) say in their description that they
need `organization_id`. Without them the
profile default from `ep account use` (or `EASYPARCEL_ACCOUNT_ID`) applies. Each tool description
ends with its prerequisites (e.g. `service_id from ep_shipment_quote`), so the assistant fetches
ids instead of guessing them.

### b) Teach a coding assistant how to use it (Claude Code / Cursor "Skills")
```bash
ep skills install          # adds EasyParcel skills to this project
ep skills install --user   # …or for all your projects
```

### c) Host it as a remote connector (ChatGPT apps / web MCP)
Run the server over HTTP instead of stdio and point a remote MCP client at it.

**With OAuth (for ChatGPT connectors / public listing):**
```bash
ep mcp --http --host 0.0.0.0 --port 8790 --oauth --public-url https://mcp.example.com
```
This turns the server into an OAuth 2.1 authorization‑server *proxy*: ChatGPT does
discovery, dynamic client registration and the login flow against it, and it relays the
actual sign‑in to EasyParcel's OAuth — each user logs in with their own EasyParcel
account. Put it behind HTTPS and register `https://mcp.example.com/mcp` as the connector
URL. (The EasyParcel app must allow `https://mcp.example.com/oauth/callback` as a
redirect URI.)

**With a pre‑issued token (simplest, for your own use):**
```bash
ep mcp --http --require-auth
```
Clients authenticate per request with their **own** EasyParcel token
(`Authorization: Bearer <token>`). Drop `--require-auth` for local testing (it then uses
your logged‑in credentials).

When a client's token has expired (or EasyParcel rejects it), the server answers HTTP 401
with `WWW-Authenticate: … error="invalid_token"` so the client refreshes and retries.
Tool arguments `account_id` / `organization_id` choose the target per call; the server's
own defaults never apply to a client's token.

**Narrow the tool surface** with `EP_MCP_ALLOWED_OPERATIONS`, a comma-separated list of
operation ids or tool names (see `ep describe`). Unset means every operation, the organization
tools included. The hosted
ChatGPT broker, for example, runs with the read-only set
`shipment.quote,shipment.list,shipment.details,shipment.track,shipment.insurance-quote,courier.list,courier.dropoff-points,account.list`;
`account.list` is how an "All my shipping accounts" sign-in finds the `account_id` the other tools take.
An unknown name stops the server at startup instead of silently exposing everything. The list is
exact: if it exposes account-scoped tools without `account.list` (or organization-scoped ones
without `organization.list`), the server still starts and logs a warning, but adds nothing.

---

## 5. For automation / servers (no browser)

Set a token in the environment and the CLI runs fully unattended:
```bash
export EASYPARCEL_ACCESS_TOKEN=...     # (and EASYPARCEL_REFRESH_TOKEN to auto‑renew)
export EASYPARCEL_ACCOUNT_ID=123456    # the account to act on (personal access tokens / all-accounts logins)
export EASYPARCEL_ORGANIZATION_ID=ABCDEF   # the organization, for ep ai-agent / whatsapp / email / workflow / crm
ep wallet
```
To check a token before a job uses it, pipe it in — it is validated (it reports how many
accounts it can reach) and never written to disk:
```bash
printf %s "$EASYPARCEL_TOKEN" | ep login --with-token
```
`ep login --non-interactive` refuses anything that would wait for a person (browser or device
approval), so a misconfigured job fails fast instead of hanging.

---

## Updating

```bash
ep upgrade            # update to the latest version  (`ep update` works too)
ep upgrade --check    # just check if there's a newer version
```
If you installed with npm, this runs `npm i -g @easyparcel/cli@latest`. For a downloaded
binary, it points you to the latest release. The `npx … mcp` setup auto‑uses the latest.

---

## Good to know

- **Where things are saved:** config in `~/.easyparcel/`; login tokens in the OS keychain
  (`ep auth status` shows `"storage"`), or in `~/.easyparcel/credentials.json` (readable only by
  you) on machines without one.
- **Live, not a demo:** the CLI talks to the live EasyParcel API at `api.easyparcel.com` (and the
  organization APIs at `app.easyparcel.com`), with the account you signed in with. There is no
  sandbox, so use `--dry-run` for anything that spends credit or sends messages (booking,
  cancelling, WhatsApp and email sends).
- **Exit codes** (for scripts): `0` ok · `2` usage error · `3` not logged in · `4` not found ·
  `5` bad input · `6` rate‑limited · `7` some batch items failed (with `--fail-on-item-error`) ·
  `8` network · `9` forbidden (signed in, but not allowed: scope, owner-only or another account).
- **Coverage:** couriers for Malaysia (MY) and Singapore (SG).

## Building / contributing

See [AGENTS.md](AGENTS.md) (architecture) and [PUBLISHING.md](PUBLISHING.md) (release steps).

```bash
npm install
npm run dev -- <args>     # run from source
npm run build             # bundle
npm run build:exe         # standalone binaries for all platforms
```

## License

MIT © EasyParcel
