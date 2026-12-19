# Softa deployment for SurStor_Dashboard

The [original guide](SOFTA_HOSTING.md) describes the project before this release.
The [contract](../softa-hosting.yaml) deploys `Sebpereira33/SurStor_Website` on
`main`. The starter origin is https://surstor-dashboard-surstor.testing.lt.

## Release

1. Validate the contract under **CI/CD → Check a contract**. Confirm one web
   service, one replica, 1 CPU reservation, 3 GiB RAM and a new 5 GiB volume.
   Wait for the integration workflow to pass before releasing. No SQL migration,
   historical import or external database is needed.
2. On **Workloads → web → Environment variables** set **SURSTOR_MASTER_KEY_B64**
   as a **secret**. Generate 32 random bytes with a cryptographic generator
   and base64-encode them. Keep a separate encrypted backup outside the volume.
   The app refuses to start without this key. If the panel creates the workload
   only after its first build, set the secret there and let it restart. Never
   regenerate a key for an existing store. No Supabase variables are required.
3. Verify `/healthz` returns success and `/vault/version.txt` matches the commit.
   Verify `/`, `/dashboard`, `/sign-in`, `/sign-up` and `/dashboard/personal`.
   Configure [verified email](#verified-email) to enable email registration.
   Existing username accounts keep their passwords and recovery codes.
4. The public Vercel build sends `/vault/` to the same Softa origin. Only
   use the Softa address for Vault API calls. For a future domain change,
   update the Vercel redirect and SURSTOR_PUBLIC_ORIGIN together. Never
   forward credentials between origins. Keep the old resource disconnected
   once verified. Retiring a linked billing resource is a separate operation.

## Verified email

1. Back up the volume and retain the original master key before enabling email.
   The first saved email upgrades the encrypted account registry from v3 to v4.
   This release reads both. Older binaries cannot open v4. To disable sending
   without rolling back data, remove the sender key and restart this release.
2. Verify the sending domain in [Resend](https://resend.com/docs/dashboard/domains/introduction).
   The default sender is `noreply@surstor.net`. To use a verified subdomain,
   set `SURSTOR_EMAIL_FROM` to a single mailbox on that subdomain.
3. Add a sending-only key for the verified domain as the Softa web workload
   **secret** `RESEND_API_KEY`. Keep it out of the frontend, repository and
   logs. Allow outbound HTTPS to `api.resend.com`. Resend receives the
   recipient and the verification email, including the short-lived code.
4. Restart the workload. Check that `/sign-up` asks for email and that a
   controlled inbox receives the code. Verify, save the separate recovery
   code, create the account, sign out, then sign in with email and password.
   No email is sent on ordinary login. Existing users can add one address
   under **Your account → Email** with their current password and a code.
   Both identifiers open the same vault. Email alone cannot recover it.

With no sender key, registration uses usernames and existing verified logins
continue to work. A configured sender that fails to deliver does not bypass
verification. Codes expire after 10 minutes or five failed attempts. Resending
invalidates the previous code. Verification grants another 10 minutes to finish
registration. Pending challenges and grants are memory-only and expire on
restart. Sending is limited to one per minute and four per hour per address,
and 40 per hour across the service.

## Account usage

The **Admin** tab runs in the dashboard on Softa. Collection and access are
off by default. Use an existing trusted account. A username, email, signup
order, API key or browser setting cannot grant administrator access.

1. Deploy the updated gateway and dashboard together. Sign in to the intended
   administrator account. Open **Your account → Security** and copy **Account ID**.
2. Inform existing users before enabling collection, including anyone with a
   running Simple integration. Upgrade local connectors and the file reporter
   to 0.3.0 or later. Older encrypted clients still work but omit summaries.
3. In **Workloads → web → Environment variables**, set
   `SURSTOR_ADMIN_ACCOUNT_ID` to that single account UUID. Restart the web
   workload. A missing or unknown ID disables both collection and access.
4. Sign in again, select **Admin** and verify a new report from a second account.
   Check that the second account has no Admin tab. Replacing the ID and
   restarting transfers access. Clearing it and restarting stops new collection
   and reads. Existing summary files remain on the volume.

Only the configured browser session can request the directory and individual
usage summaries. Each request requires the bound account and CSRF headers.
No extra service, SQL database, public analytics endpoint or Vault keys are needed.
The directory includes existing accounts and their registration dates. Counts
begin with successful new writes. Imported reports use the event's UTC date,
even for an older date. No historical ciphertext is scanned or decrypted.

The server writes a separate authenticated, encrypted `usage-<account-id>.enc`
file under the account directory on the same volume. Back it up with the
registry and tenant stores. Keep the master key separate. Retain or remove
the associated file with its account under the deployment's retention policy.
Each file holds up to 2,000 summaries. Event IDs are hashed per account for
deduplication. Conflicting summaries under the same ID are excluded. A failed
summary write logs an error and flags the admin view until restart. It never
asks clients to repeat an already durable Vault write. A crash between writes
can leave a summary missing. These reports are for operations, not billing.

Activity counts accounts that reported usage. Tools are identified by reports,
not by scanning devices. The admin browser estimates missing costs using
the same catalog as the user view. Unpriced activity and currencies other
than USD are shown separately. Cache counts are included in input tokens.

## Storage and boundaries

Nginx serves the public site and encrypted client on port 8080. Only Vault
account and MCP paths reach the gateway on 127.0.0.1:8090. The gateway binds
exclusively to loopback. Keeping nginx and Java under one supervisor preserves
this boundary on Softa, which creates one pod per service. The supervisor
forwards termination and removes the temporary key copy. The storage secret
is removed from the child environment. Health checks reach the gateway.

One writer owns `/data/accounts`, including the registry and encrypted Etch
stores. CAD3/Lattice records carry signed metadata and encrypted
payloads. Local connector and browser uploads are encrypted on the device.
When a user generates a Simple key, the remote MCP endpoint at
`/vault/api/usage-mcp` can process that key’s usage metadata in memory
before encrypting it to the workspace public key. Keep body and credential
logging disabled at ingress. The server sees email addresses, usernames, sizes, timing and opaque session
tags. Browser keys stay on the client. No Memory peer listener is exposed.
Updates briefly stop the writer. Never scale this service to multiple replicas.

This pilot allows up to 100 accounts, four concurrently open engines and
2,000 records per account. The 5 GiB volume is shared. Monitor actual disk
space, increase it before exhaustion and verify backup restores with an
isolated volume and its matching key. A rollback changes images only.
Before relying on snapshots, test a restore taken with the writer stopped.
Do not use a running-volume snapshot as proof of application consistency.

The Docker build uses the model-free Maven profile and the frontend suites.
The GitHub workflow separately tests real browser registration, usage, lock,
account isolation, reporter interoperability and restart persistence with
synthetic data on loopback. Docker is needed for those tests.
