# ChatGPT OAuth pilot (pre-registered client)

This first OAuth slice enables a private ChatGPT connection to the existing
upload-only Simple MCP endpoint. It does not collect host telemetry or expose
Vault reads. No user credential is bundled in a plugin or placed in a URL.

## Status and limits

OAuth is disabled unless all three client configuration variables below are
set. Partial or invalid configuration refuses startup. Keep the current Simple
keys and encrypted clients working independently.

This pilot supports authorization code + S256 PKCE, rotating refresh tokens,
one confidential client, an exact HTTPS callback allowlist, and the single
`usage:write` scope. It does not support CIMD, DCR, or read-only usage analytics.
Access expires after 15 minutes. ChatGPT can renew access without another
sign-in, provided the host supports and retains refresh tokens. A connection
expires after 30 days without a successful renewal or 90 days after consent,
whichever comes first. Reauthorization creates a new connection.

Pending requests expire after ten minutes and codes after one minute. Both
queues are bounded and held only in process memory; a restart invalidates
pending authorizations and codes. Access tokens are separately revocable in
the existing encrypted AccountStore. Refresh grants survive restart. The
Connect & import screen lists each durable connection even after its access
token expires. Revocation, password change and recovery invalidate the entire
connection and its access token. Other accounts and independent Simple keys
keep their existing authorization behavior.

Each successful refresh returns a new access token and a new refresh token,
retires the previous access token, and extends the idle deadline within the
original absolute deadline. The client must serialize refresh requests and
atomically replace its saved pair. Reusing an authentic older refresh token
revokes the entire family; do not retry a refresh with the old token after an
uncertain response. Start fresh authorization instead. Modified tokens and
wrong client/resource bindings do not trigger family revocation.

Only the current refresh digest and bounded grant state are stored, inside
the existing authenticated encrypted registry. Refresh token authentication
uses a separate HMAC domain; no plaintext refresh or access credential is
persisted. Rotation and replay revocation each commit in one atomic registry
write before a successful response. An uncertain write poisons the store and
requires operator inspection and restart, as for other account mutations.

## Softa setup

First test the branch in an isolated environment with synthetic accounts and
a separate volume and master key. The production `main` branch auto-deploys.
Never copy an existing production volume into a simultaneously running writer.

**Storage upgrade:** the first successful OAuth code exchange upgrades the
encrypted account registry from schema 3/4 to schema 5. It never downgrades,
even after all OAuth connections are revoked. Take a consistent backup with
the writer stopped and retain the master key before enabling OAuth. Older
builds refuse schema 5 and cannot be used for an in-place rollback. Prefer a
forward fix; restoring a pre-upgrade backup loses subsequent account changes
and needs a coordinated maintenance plan. Merely deploying with OAuth disabled
does not upgrade the registry. Staging must verify both legacy schemas.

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

The authorization, token and revocation URLs are `/vault/oauth/authorize`,
`/vault/oauth/token` and `/vault/oauth/revoke`. Discovery is public at
`/.well-known/oauth-authorization-server` and
`/.well-known/oauth-protected-resource/vault/api/usage-mcp` (also at the root
protected-resource path). The issuer metadata advertises `S256`,
`client_secret_basic`, and issuer identification. Token exchange requires the
exact resource, client credentials, redirect URI and PKCE verifier.

Renewal uses `POST /vault/oauth/token`, HTTP Basic client authentication and
`application/x-www-form-urlencoded` fields `grant_type=refresh_token`,
`refresh_token=<current token>` and `resource=<exact MCP URL>`. An optional
`scope` must remain exactly `usage:write`. The response includes `access_token`,
`refresh_token`, `token_type`, `expires_in` and `scope`; save both new tokens.
Unknown, expired, revoked or replayed refresh credentials return `invalid_grant`.

Revocation uses the same Basic client authentication and form encoding at
`POST /vault/oauth/revoke`, with `token=<refresh or access token>` and an
optional `token_type_hint`. It revokes the connection, returns HTTP 200 for
unknown or already-revoked tokens, and never accepts a browser cookie. An
expired access token may already have been pruned, so retain the refresh token
or use the dashboard's stable connection ID to revoke a connection.

Nginx forwards the OAuth and well-known paths to the Java gateway. It preserves
Basic client authentication only on the token and revocation endpoints; legacy Basic headers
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
- Test renewal after access expiry and process restart, both legacy registry
  migrations, idle and absolute expiry, rotating pairs, old-token replay,
  simultaneous refreshes, forged tokens and authenticated idempotent revocation.
- Confirm a failed atomic write returns no usable replacement response and the
  server refuses further mutations until restarted; retain existing store tests.
- Test the consent screen with login, unlock, account switching and expired
  requests. Confirm no automatic approval or background upload occurs.
- Do not enable production OAuth until the branch tests and a staging
  ChatGPT connect/cancel/reconnect smoke test pass.

## Next slice

Run the complete Linux backend and Nginx/browser integration suites and a real
ChatGPT connect/renew/revoke smoke test, then complete public plugin metadata,
privacy documentation and reviewer workflows. Keep all per-user scopes and
account mappings enforced server-side. OAuth alone does not provide measured
ChatGPT usage: report only actual host-supplied per-request counts.
