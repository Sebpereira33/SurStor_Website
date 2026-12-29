# Connect Kimi Code to SurStor

1. Sign in at [SurStor](https://www.surstor.net/dashboard/personal). In **Connect & import → Simple**, generate a dedicated upload-only key for Kimi Code. Keep it private. The Automatic key belongs to the local connector.
2. Use a secret manager to set `SURSTOR_KIMI_KEY` for the Kimi Code process, or use one of the temporary terminal prompts below. Enter only the key, without a Bearer prefix. Start a fresh session from that terminal. Do not put the key in chat, command history, a plugin file or your repository. Only use trusted plugins and tools in this session because child processes may inherit the variable.
3. Inside Kimi Code run the command below. Review the plugin and accept the installation if you trust it. Run `/reload` and check `/mcp` for SurStor.

   ```text
   /plugins install https://github.com/Sebpereira33/SurStor_Website/tree/main/integrations/surstor-kimi
   ```

   For an offline installation source, extract the downloaded ZIP and use `/plugins install <path-to-extracted-folder>` with the folder containing `kimi.plugin.json`. A network connection is required for the tools.
4. Ask “Check my SurStor connection without saving usage.” Only after a successful check, request an upload for one measured request. A check does not create a dashboard entry.

## Temporary key prompts

Run one example in a fresh terminal. Both clear the temporary setting when Kimi exits. Use a new terminal without a previously configured key.

### PowerShell

```powershell
$key = Read-Host 'SurStor Simple key' -AsSecureString
try {
    $env:SURSTOR_KIMI_KEY = [System.Net.NetworkCredential]::new('', $key).Password
    kimi
} finally {
    Remove-Item Env:SURSTOR_KIMI_KEY -ErrorAction SilentlyContinue
    $key.Dispose()
}
```

### Bash

```bash
(
  IFS= read -r -s -p 'SurStor Simple key: ' SURSTOR_KIMI_KEY || exit 1
  printf '\n'
  export SURSTOR_KIMI_KEY
  kimi
)
```

## Reporting and removal

This plugin cannot read Vault history or measure tokens on its own. If your host has no measured counts, use a supported provider export in **Connect & import**. SurStor processes usage metadata on its server and encrypts it before storage. Administrators can see account-linked summaries when usage reporting is enabled.

On an authentication failure, check that the current Kimi Code version supports `bearerTokenEnvVar`, that you started Kimi from the configured terminal and that the Simple key is active. Keys expire after 30 days. To disconnect, revoke the matching key in **Connect & import**, run `/plugins remove surstor-kimi` and remove any saved secret.
