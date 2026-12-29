# SurStor for Codex and Kimi Code

These packages are available directly from this repository. They are independent of the private ChatGPT pilot. Sign in to [SurStor](https://www.surstor.net/dashboard/personal) during setup. Codex uses a dedicated upload key and Kimi Code uses browser sign-in. Keep keys out of chats and repositories.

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

## Package maintenance

Run `python integrations/package.py` at the repository root after editing the source directories. Run `python integrations/package.py --check` to check both ZIPs. Test a fresh install with a dedicated test account before promoting a release. Revoke its connection afterward.
