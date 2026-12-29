# Connect Kimi Code to SurStor

Version 1.1.0 uses browser sign-in. You can create a SurStor account during setup. You do not need an API key or a second account if you already use SurStor.

## Install and sign in

1. In **Kimi Code** run the following command. Review the plugin and approve the installation if you trust it.

   ```text
   /plugins install https://www.surstor.net/downloads/surstor-kimi.zip
   ```

   If you downloaded the ZIP yourself, extract it first and install the folder containing `kimi.plugin.json` with `/plugins install <folder>`. To switch from version 1.0.1, remove the old plugin with `/plugins remove surstor-kimi` before installing.

2. Run `/reload`, then start sign-in.

   ```text
   /mcp-config login plugin-surstor-kimi:surstor
   ```

3. Approve the authentication request in Kimi. Open the authorization page on the same computer as Kimi Code. Verify the SurStor host is `surstor-dashboard-surstor.testing.lt`. Sign in or create an account, unlock your Vault and confirm the username. Choose **Allow usage reporting** only if you initiated this connection. The browser returns to Kimi on a temporary local address at `127.0.0.1`. Never share the sign-in URL, codes, passwords or tokens in chat.
4. Check `/mcp`, then ask **Check my SurStor connection without saving usage.** This check creates no usage record.

## Report usage

Ask for one completed request only when you have measured input and output counts, model, provider and timestamp. You can ask for a preview first. Open **Usage** in [SurStor](https://www.surstor.net/dashboard/personal) and select **Refresh** after reporting. If measured counts are unavailable, import a supported provider export instead.

The plugin cannot count tokens itself, read your Vault or enable background reporting. SurStor processes usage metadata over HTTPS and encrypts it before storage. Administrators can see account-linked summaries if reporting is enabled.

## Troubleshooting and disconnection

- If the browser is on a different machine, use Kimi locally. A remote terminal, container or SSH session can prevent the local callback from reaching Kimi. Start a new login after a timeout.
- Access tokens last up to 15 minutes. Kimi can request renewal. If prompted, sign in again. Connections expire after 30 days without renewal or 90 days after approval.
- If Kimi still asks for `SURSTOR_KIMI_KEY`, check `/plugins info surstor-kimi` and install the OAuth version above. Revoke the old Simple key after confirming the new connection and remove the saved variable.
- For a key-only environment, use the [previous Simple key plugin and guide](https://github.com/Sebpereira33/SurStor_Website/tree/163c8f169c441085a7b9830071a7e342a4142116/integrations/surstor-kimi). Use its key instructions and install that [versioned ZIP](https://raw.githubusercontent.com/Sebpereira33/SurStor_Website/163c8f169c441085a7b9830071a7e342a4142116/public/downloads/surstor-kimi.zip) instead of the current download URL. Install only one version at a time.
- To disconnect, open **Connect & import** in SurStor, find **Kimi Code OAuth** under active upload keys and select **Revoke**. Then run `/plugins remove surstor-kimi` and `/reload` in Kimi Code.
