# ChatGPT OAuth pilot (pre-registered client)

This first OAuth slice enables a private ChatGPT connection to the existing
upload-only Simple MCP endpoint. It does not collect host telemetry or expose
Vault reads. No user credential is bundled in a plugin or placed in a URL.

## Status and limits

OAuth is disabled unless all three client configuration variables below are
set. Partial or invalid configuration refuses startup. Keep the current Simple
keys and encrypted clients working independently.

This pilot supports authorization code + S256 PKCE, one confidential client,
an exact HTTPS callback allowlist, and the single `usage:write` scope. It does
not support refresh tokens, CIMD, DCR, or read-only usage analytics. Access
expires after 15 minutes; users must reauthorize after expiry. **Do not publish
this as a continuous-connection integration until refresh-token lifecycle and
reviewer workflows have been implemented and tested.**

Pending requests expire after ten minutes and codes after one minute. Both
queues are bounded and held only in process memory; a restart invalidates
pending authorizations and codes. Access tokens are separately revocable in
the existing encrypted AccountStore. They survive restart until their short
expiry, and password change/recovery revokes them like other API tokens.

## Softa setup

First test the branch in an isolated environment with synthetic accounts and
a separate volume and master key. The production `main` branch auto-deploys.
Never copy an existing production volume into a simultaneously running writer.

1. Create a custom MCP connection in ChatGPT using OAuth and this server URL:
   `https://surstor-dashboard-surstor.testing.lt/vault/api/usage-mcp`.
2. Open Advanced OAuth settings and copy the exact callback URL shown by
   ChatGPT. A discovery failure is expected until the server is configured.
3. Configure the `web` workload:
   - `SURSTOR_OAUTH_CLIENT_ID`: a chosen identifier such as `surstor-chatgpt`.
   - `SURSTOR_OAUTH_CLIENT_SECRET`: a separately generated random secret of
     at least 32 printable ASCII characters. Store it as a deployment secret;
     this is an OAuth client secret, not a user's existing Simple upload key.
   - `SURSTOR_OAUTH_REDIRECT_URIS`: the exact HTTPS callback URL. Multiple
     callback URLs may be comma-separated (maximum eight); no wildcards,
     query strings, or fragments are accepted.
4. Keep `SURSTOR_PUBLIC_ORIGIN` equal to the public Softa origin, without a
   trailing slash. The OAuth issuer is that origin; the resource is the full
   `/vault/api/usage-mcp` URL. Keep the original account master key unchanged.
5. Enter that client ID and secret in ChatGPT, select user-defined registration
   and `client_secret_basic`, and retry discovery. Copying a client secret
   belongs in secret settings, never a chat or repository.
6. Start authorization. Sign in and unlock SurStor, verify the displayed
   account, then approve usage reporting. Cancellation returns `access_denied`
   and creates no upload token. If the administrator has enabled summary
   collection, the consent screen discloses that summaries are visible to them.
7. Run `surstor_check_connection`. This creates no usage record. Only submit
   measured per-request counts when the host supplies them; never infer counts,
   send prompts, or treat session totals as one request.

The authorization and token URLs are `/vault/oauth/authorize` and
`/vault/oauth/token`. Discovery is public at
`/.well-known/oauth-authorization-server` and
`/.well-known/oauth-protected-resource/vault/api/usage-mcp` (also at the root
protected-resource path). The issuer metadata advertises `S256`,
`client_secret_basic`, and issuer identification. Token exchange requires the
exact resource, client credentials, redirect URI and PKCE verifier.

Nginx forwards the OAuth and well-known paths to the Java gateway. It preserves
Basic client authentication only on the token endpoint; legacy Basic headers
remain stripped from account and MCP paths. No TLS or network isolation change
is needed. Body, query and credential logging must remain disabled at ingress.

## Release checks

- Test discovery through Nginx, not only against the Java port.
- Reject unknown clients, unregistered callbacks, duplicate parameters, plain
  PKCE, incorrect verifiers, wrong resource, expired codes and code replay.
- Require the existing exact Origin, bound account and CSRF headers for consent.
- Verify separate accounts, cancellation, expiry, key revocation and password
  recovery. Confirm the OAuth credential cannot read Vault data or authenticate
  as a browser session.
- Test the consent screen with login, unlock, account switching and expired
  requests. Confirm no automatic approval or background upload occurs.
- Do not enable production OAuth until the branch tests and a staging
  ChatGPT connect/cancel/reconnect smoke test pass.

## Next slice

Implement durable encrypted OAuth grants and rotating refresh tokens with
replay detection and family revocation, add a connection-management UI, and
complete public plugin metadata and review tests. Keep all per-user scopes and
account mappings enforced server-side.
