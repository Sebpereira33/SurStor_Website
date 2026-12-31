---
name: setup
description: Set up, check, troubleshoot or turn off the SurStor usage connector for local Claude Code. Use when the user asks about SurStor and Claude Code token or cost reporting.
disable-model-invocation: true
---

# SurStor for Claude Code

Use the local SurStor connector for measured Claude Code usage. Loading this plugin alone does not install hooks or upload data. Act only on the user's request. Never read or display credentials, environment values, transcripts, prompts, responses or recovery codes. Never send a sample event.

If the user ran `/surstor:setup` without instructions, offer setup, a connection check or removal. Ask which action they want. Do not modify settings or install anything on invocation.

## Check the connection

If the user wants a check, run `surstor-agent check claude-code` in their local Claude Code environment when permitted. It checks upload access without saving usage. Report the result and stop. If this session is remote or lacks shell access, give the user the command for their local terminal. Never claim a connection from a different device or a different integration.

## Set up automatic reporting

1. Explain the scope first. The connector adds user-wide Stop and SubagentStop hooks. It reads local Claude Code session files after turns, including earlier requests in a session on first use. It encrypts measured usage locally. With administrator reporting enabled, the service also receives an account-linked summary including dates, models, providers, tools, counts and costs. Confirm the user wants this before changing their environment.
2. If the connector is missing, use Python 3.11 or newer and pipx. Show this installation command and run it only if authorized.

   ```sh
   pipx install "https://github.com/Sebpereira33/SurStor_Website/archive/refs/heads/main.zip#subdirectory=usage-bridge"
   ```

3. Have the user open [SurStor](https://www.surstor.net/dashboard/personal), select **Connect & import → Automatic → Claude Code**, name the device and generate a dedicated upload key. Have them run `surstor-agent setup claude-code` in their own interactive terminal and paste the key only at the hidden prompt. Never ask them to send the key in chat or store it in a project.
4. Ask them to restart Claude Code, review the hooks in `/hooks` and approve if appropriate. Run the connection check above. For an end-to-end test, use a new session for a normal task, then open **Usage → Refresh**. Verify the actual record before claiming reporting works.

## Troubleshoot or disconnect

- For a missing, expired or revoked key, repeat setup with a new Automatic key. A Simple key is incompatible. Upload keys expire after 30 days.
- If the check succeeds but no event appears, check that hooks are enabled and the host supplies per-request measurements. Never guess, subtract session totals or submit a second report for a request the hook handles. Cloud-only sessions may lack local logs. Suggest importing a supported usage file if measurements are available elsewhere.
- On an explicit request to stop, run or provide `surstor-agent remove-hook claude-code`, then have the user revoke the matching key in **Connect & import**. Removing the plugin alone leaves the hooks in place. Do not remove unrelated hooks or keys.
