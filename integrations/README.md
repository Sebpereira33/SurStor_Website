# SurStor for Claude, Claude Code, Codex and Kimi Code

These packages are available directly from this repository. They are independent of the private ChatGPT pilot. Sign in to [SurStor](https://www.surstor.net/dashboard/personal) during setup. Codex and Claude Code use dedicated upload keys. Claude.ai and Kimi Code use browser sign-in. Keep keys out of chats and repositories.

## Codex skill

In local Codex with the skill installer, send this instruction.

```text
$skill-installer install https://github.com/Sebpereira33/SurStor_Website/tree/main/integrations/surstor-codex
```

Alternatively, extract [surstor-codex.zip](https://www.surstor.net/downloads/surstor-codex.zip) into the user skills directory so the file is at `~/.agents/skills/surstor-codex/SKILL.md`. Restart Codex and ask “Use $surstor-codex to set up SurStor on this machine.”

The skill guides installation and checks. Automatic uploads require the separate local connector, an Automatic key and approved user-wide hooks. See [the setup and removal instructions](surstor-codex/SKILL.md). A successful connection check creates no usage record.

## Kimi Code plugin

Follow the [OAuth setup guide](surstor-kimi/SETUP.md). Run these commands one at a time inside Kimi Code.

```text
/plugins install https://www.surstor.net/downloads/surstor-kimi.zip
/reload
/mcp-config login plugin-surstor-kimi:surstor
```

Approve authentication and sign in or create a SurStor account in the browser on the same device. Verify the account and approve usage reporting. No API key is needed. Ask "Check my SurStor connection without saving usage." Only explicitly requested, measured usage can be reported. The plugin cannot count tokens or read your history.

## Claude.ai skill

1. Download [surstor-usage.zip](https://www.surstor.net/downloads/surstor-usage.zip). In Claude, open **Customize → Skills**, choose **Upload skill** from the add menu, upload the ZIP intact and enable it. Skills require code execution and file creation.
2. In **Customize → Connectors**, add a custom connector named **SurStor Usage**. Enter `https://surstor-dashboard-surstor.testing.lt/vault/api/usage-mcp`. Leave optional client fields empty. Connect, sign in or create a SurStor account and approve reporting. Your workspace may require an administrator to enable this.
3. Ask "Check my SurStor connection without saving usage." The connector can upload metadata but cannot read your vault. A check creates no record. To disconnect, revoke **Claude OAuth** under **Connect & import**.
4. For a report, supply the actual model, provider, timestamp and measured input and output counts for one completed request. Ask for a preview, then ask to upload once. Claude.ai may lack these counts. See the [reporting rules](surstor-usage/SKILL.md). The service encrypts reports before storage. Administrators can see account-linked summaries when reporting is enabled.

## Claude Code plugin

Run this command in your terminal to load the setup plugin for one session.

```sh
claude --plugin-url https://www.surstor.net/downloads/surstor-claude-code.zip
```

Alternatively, download [surstor-claude-code.zip](https://www.surstor.net/downloads/surstor-claude-code.zip) and run `claude --plugin-dir ./surstor-claude-code.zip` from the download folder. For repeated use, extract the ZIP into `~/.claude/skills/surstor/`, with the hidden `.claude-plugin` directory directly inside it.

Run `/surstor:setup` and choose setup, check or removal. Automatic reporting requires the separate local connector, a dedicated Automatic key and user-wide hooks. Enter the key only at the hidden terminal prompt. The connector reads local session logs, including earlier requests in the current session. It stays active after the setup plugin closes. See [setup and removal](surstor-claude-code/skills/setup/SKILL.md).

## Package maintenance

Run `python integrations/package.py` at the repository root after editing the source directories. Run `python integrations/package.py --check` to check all ZIPs. Test a fresh install with a dedicated test account before promoting a release. Revoke its connection afterward.
