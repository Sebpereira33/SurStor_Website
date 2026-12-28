# Encrypted usage reporting

Sign in to your existing workspace. If you are new to SurStor, create a workspace
on the dashboard and save the recovery code privately.
Use your sign-in email or existing Vault username for sign-in. The reporter's
`--username` accepts either. Old Supabase credentials and tokens remain retired.

## What administrators can see

When account usage reporting is enabled, SurStor administrators can see
your account name, registration date and activity by UTC date, provider,
model and tool, including input, output and cache counts, reporting status
and costs. Simple mode builds this summary on Softa. The updated browser,
agent and Python reporter send it separately from the encrypted record.
An event UUID is used to avoid duplicates and stored as a per-account hash.

The summary excludes session and project IDs, prompts, responses, paths,
passwords and keys. Keep sensitive information out of model and tool names.
Full records remain encrypted in your Vault. Reports already stored in the
Vault are not read for administrator analytics.

## ChatGPT (private OAuth pilot)

1. In [ChatGPT Plugins](https://chatgpt.com/plugins), open **SurStor Usage (Production)**
   and choose **Connect**. If you see **Try in chat**, go to step 3.
   If the private plugin is missing, ask your workspace administrator about access.
   You can skip API key generation and custom MCP setup.
2. Sign in to SurStor and unlock your Vault. An existing production account works.
   Staging accounts are separate. Check the account shown and select **Allow usage reporting**.
   If the request expires, start again from **Connect** in ChatGPT.
3. Select **Try in chat** and ask “Run `surstor_check_connection` using SurStor Usage (Production).”
   A successful check confirms upload access without saving a usage record.
4. Ask ChatGPT to call `surstor_report_usage` once per completed request only when
   it has measured token counts for that request. Open **Usage** and select **Refresh**
   after a report. If counts are unavailable, import a supported usage file from your provider.
   Never guess counts or include prompts, responses, paths or credentials.

OAuth grants upload access only (`usage:write`). It does not collect token counts
automatically or grant access to your Vault history. As in Simple mode, SurStor
processes usage metadata on the server and encrypts it before storage.
To withdraw access, open **Connect & import** and find **ChatGPT OAuth** under
**Active upload keys**. Choose **Revoke**, then **Confirm revoke**.

## Simple mode (remote MCP clients with Bearer authentication)

1. In **Connect & import**, select **Simple** and generate a named API key.
2. Add a Streamable HTTP MCP server in your tool using the URL shown there.
   The hosted address is `https://surstor-dashboard-surstor.testing.lt/vault/api/usage-mcp`.
   Use Bearer authentication with the full Simple key in the tool’s secret field.
   For a custom header use `Authorization: Bearer <simple-key>`. Never paste the key into a chat, URL or repository.
3. Reconnect and call `surstor_check_connection` with an empty object. This checks the key without storing anything.
4. Call `surstor_report_usage` once per completed request using real counts.
   Refresh Usage to see the result. A connected agent cannot report counts it cannot access.

Simple mode sends metadata over HTTPS. The Softa service processes it in memory
and encrypts it for your workspace before storage. For on-device encryption,
use Automatic or file import. Never include prompts, output, file paths or credentials.
Each Simple key is upload-only, expires after 30 days and can be revoked in **Connect & import**.
Local connector keys and full Vault credentials cannot be used at this endpoint.

The report tool takes a single flat object. Follow the [event contract](/vault/event-contract.md)
with these restrictions for measured usage.

- Supply a unique `event_id` UUID, `occurred_at` with timezone, `provider`, `model`,
  `integration`, `usage_source`, `input_tokens` and `output_tokens`.
  The tool defaults `version` to 1 and `usage_status` to `reported`. Only these values are accepted.
- Include cache reads and writes in input tokens. Omit unknown optional fields.
  Optional fields are `cache_read_tokens`, `cache_write_tokens`, `session_id`,
  `project_id` and `cost`. Cost requires amount, currency, kind and pricing_version.
- Keep the same key, event ID, time and fields for retries. An identical retry
  returns `duplicate: true`. Avoid using multiple collectors for the same request.
- A 401 means the key is missing, expired, revoked or for another mode.
  Check the tool error for rejected fields. If tools are unavailable, confirm
  your client supports remote MCP with a Bearer key. No local hook runs in Simple mode.

## Automatic mode (local connector)

In **Connect & import**, choose **Automatic**, select a tool and give your device a recognizable name.
Choose **Generate API key**. Copy the complete key before you close the page.
The key contains the upload credential, workspace identifier and public encryption
key. A trusted full Vault client token from Account settings is a different credential.

Install [pipx](https://pipx.pypa.io/stable/installation/) with Python 3.11 or newer.
Run this once in a terminal.

```sh
pipx install "https://github.com/Sebpereira33/SurStor_Website/archive/refs/heads/main.zip#subdirectory=usage-bridge"
```

For an older installation, use `pipx uninstall surstor-vault-report` before reinstalling.
Setup prompts for your key without displaying it, checks upload permission without writing an
event and saves the key in the system credential store under the tool name.
Use a separate key per tool. Never paste the key into a chat, config file, command line or log.
A headless client can instead inject `SURSTOR_USAGE_KEY` from a secret manager into
the connector process alone. This environment variable takes priority over saved credentials.
The connector sends records directly to the hosted SurStor workspace at
`https://surstor-dashboard-surstor.testing.lt/vault/mcp` and refuses redirects.

### Claude Code

```sh
surstor-agent setup claude-code
surstor-agent check claude-code
```

### Codex

```sh
surstor-agent setup codex
surstor-agent check codex
```

Setup for these two hosts installs user-wide Stop and SubagentStop hooks.
Check the proposed commands in your host, then restart and approve the hooks.
Codex users should review them in `/hooks`. Run a new request, then return to
Usage. The unlocked overview checks for changes every 30 seconds while visible.
Click Refresh to check immediately.

**Collection scope.** The hook reads local JSONL transcripts when the host supplies a path
in its configuration directory. This includes earlier entries in that session on first run.
Claude Code groups assistant blocks by request ID and adds cache reads and writes to input.
Codex uses per-request last_token_usage and ignores repeated cumulative counters.
Codex transcript formats can change. If a tool omits session logs, model IDs or
usable counts, collection can be incomplete. The connector recognizes standard
Anthropic Claude Code and OpenAI Codex sessions. For a different provider, use
explicit events with the correct provider. Prices are omitted unless provided
by the source. The collector marks host USD cost estimates separately from
provider-reported charges. Local checkpoints retain a byte offset and, for
Codex, the last total and model. Prompts, file contents and tool results are
never included in reports. Review the [Claude Code hooks](https://code.claude.com/docs/en/hooks)
and [Codex hooks](https://developers.openai.com/codex/hooks/) documentation.

To stop automatic collection, run `surstor-agent remove-hook claude-code` or
`surstor-agent remove-hook codex`, then revoke the matching key. Setup preserves
other entries and saves the original settings beside the file with a
`.before-surstor` suffix. Remove the saved entry from your system credential store
if you no longer need it. When changing workspaces use a fresh session.

### Cursor, Claude Desktop and other MCP hosts

Run `surstor-agent setup cursor` or `surstor-agent setup claude-desktop`.
Merge this entry into [Cursor's MCP configuration](https://cursor.com/docs/mcp)
at `~/.cursor/mcp.json`. For Claude Desktop use `claude_desktop_config.json`
and replace `cursor` in args with `claude-desktop`.

```json
{"mcpServers":{"surstor-usage":{"command":"surstor-agent","args":["mcp","cursor"]}}}
```

Restart the host. If the executable is missing from the desktop app's PATH,
use the full path returned by `where.exe surstor-agent` or `command -v surstor-agent`.
For custom software run `surstor-agent setup custom` then
`surstor-agent report custom --file usage.jsonl` or start `surstor-agent mcp custom`.
The local stdio server exposes `surstor_check_connection` and `surstor_report_usage`.
Pass one [measured event](event-contract.md) directly as tool arguments.
MCP cannot measure usage by itself. Avoid using multiple reporters for one request.

### Troubleshooting

- **401** means the credential is expired, revoked or invalid. Generate another
  key in Connect & import and run setup again. Keys expire after 30 days.
- **429** means the workspace write limit was reached. Wait a minute. Hooks retry
  from the last saved position at the next stop.
- **413** means the workspace is full. The current pilot supports 2,000 records.
- For a missing keyring, install or unlock an OS credential store. Never use a
  plaintext keyring backend. Check the account and tool with the check command.
- On a shared workstation, other programs running as your user may access saved
  credentials. Revoke lost keys in **Connect & import → Active upload keys**.
  Revocation prevents new uploads. Existing encrypted records remain readable.

### How local agent encryption works

The browser derives an X25519 recipient key locally from the unlocked vault.
Only its public part goes into the copied key. The connector uses a fresh ephemeral
X25519 key per report, HKDF-SHA256 and AES-256-GCM. The server checks the upload
credential and frame, then stores encrypted records in the account's existing Etch
store. The dashboard validates the decrypted event before adding it to totals.
The server sees timing, sizes, opaque retry identifiers and any enabled usage summaries. A key holder can
submit inaccurate reports or consume storage, but cannot list records, decrypt
previous uploads or manage the account. Identical resends with the same key
use the same retry identifier. Different keys can consume extra storage for
the same event. The dashboard deduplicates matching event IDs and excludes conflicts.

## Browser

Select **Connect & import**, choose JSON or JSON Lines, check the number of
events and select **Encrypt and save**. Import only the usage fields described
in [the event contract](event-contract.md). Omit prompts, tool arguments,
responses and credentials. Each request needs a stable UUID. Include cache reads
and writes in the input count. If your tool omits a cost, the dashboard can estimate it
in your browser when token counts and standard API rates are available for
that model and date. Requests without a reported cost or a matching estimate
are excluded from cost totals.

## Interactive Python reporter

From a trusted terminal with Python 3.11 or later, install the reporter from the
website source. Use the exact HTTPS origin that serves your dashboard. Do not add
the /vault/ path to the origin.

```sh
python3 -m pip install "https://github.com/Sebpereira33/SurStor_Website/archive/refs/heads/main.zip#subdirectory=usage-bridge"
surstor-vault-report --url https://surstor-dashboard-surstor.testing.lt --username YOUR_USERNAME --check
surstor-vault-report --url https://surstor-dashboard-surstor.testing.lt --username YOUR_USERNAME --file usage.json
```

The terminal prompts for the password. It authenticates using a derived proof,
unlocks your encryption keys locally and encrypts each event before upload.
Never place your password or recovery code in an agent configuration. The
reporter uses the Vault gateway. Use the agent connector above for automatic collection. This interactive command accepts files only.

Identical retries are skipped. Correct conflicting IDs before reimporting.
Use a single uploader per account. Simultaneous imports can leave duplicate
encrypted records even though the dashboard deduplicates totals.
Records are permanent in this release. The pilot supports up to 2,000 records
per account and 1,000 events per file (1 MiB). The server can see email addresses, usernames,
request times, encrypted record sizes and opaque session identifiers.
