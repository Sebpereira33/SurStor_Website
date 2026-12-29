# SurStor for Codex and Kimi Code

These packages are available directly from this repository. They are independent of the private ChatGPT pilot. Sign in to [SurStor](https://www.surstor.net/dashboard/personal) to create a dedicated upload key per device. Keep keys out of chats and repositories.

## Codex skill

In local Codex with the skill installer, send this instruction.

```text
$skill-installer install https://github.com/Sebpereira33/SurStor_Website/tree/main/integrations/surstor-codex
```

Alternatively, extract [surstor-codex.zip](https://www.surstor.net/downloads/surstor-codex.zip) into the user skills directory so the file is at `~/.agents/skills/surstor-codex/SKILL.md`. Restart Codex and ask “Use $surstor-codex to set up SurStor on this machine.”

The skill guides installation and checks. Automatic uploads require the separate local connector, an Automatic key and approved user-wide hooks. See [the setup and removal instructions](surstor-codex/SKILL.md). A successful connection check creates no usage record.

## Kimi Code plugin

Follow the [key setup instructions](surstor-kimi/SETUP.md) to start Kimi Code with a Simple key in `SURSTOR_KIMI_KEY`. Then run this slash command in Kimi Code.

```text
/plugins install https://github.com/Sebpereira33/SurStor_Website/tree/main/integrations/surstor-kimi
```

You can also download [surstor-kimi.zip](https://www.surstor.net/downloads/surstor-kimi.zip) and install the extracted folder. Run `/reload` and ask “Check my SurStor connection without uploading usage.” This integration reports one measured request only when asked. It cannot count tokens or read your history.

## Package maintenance

Run `python integrations/package.py` at the repository root after editing the source directories. Run `python integrations/package.py --check` to check both ZIPs. Test a fresh install with a dedicated key before promoting a release. Revoke that key afterward.
