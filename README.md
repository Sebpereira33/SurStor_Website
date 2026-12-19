# SurStor website and encrypted dashboard

The Vite website at `/` and the example at `/dashboard` use fictional data.
Personal usage lives at `/vault/` on Softa. The legacy personal dashboard and
sign-in links lead to the encrypted workspace. `/sign-up` starts registration.
The website also serves `/local-memory` and `/enterprise`.

The [optional admin view](docs/softa-deployment.md#account-usage) shows registered
and active accounts, new usage summaries, tool and model totals, and costs.
It is disabled until a Softa operator designates an existing account.

The dashboard starts with new accounts and an empty Etch volume. It does not
import internal test data. [Email registration](docs/softa-deployment.md#verified-email) uses a one-time
code at signup, then an email and password for sign-in. Existing usernames
still work. Save the separate recovery code offline. Without a configured
sender, new accounts use usernames. Use [upload-only agent keys, MCP, browser imports or the Python reporter](usage-bridge/encrypted-usage.md)
for measured usage. The former Supabase and OAuth sign-in flows, hosted upload
tokens, REST ingestion endpoints and SQL dependencies have been removed.

## Agent reporting

From **Connect & import**, issue one upload-only key per tool and mode.
**Simple** uses remote MCP at `/vault/api/usage-mcp` without a local install.
It requires measured counts from the host. The service processes usage metadata
over HTTPS and encrypts it before storage. **Automatic** uses a local connector
to encrypt on the device and supports hooks for Claude Code and Codex. Follow the
[setup instructions](usage-bridge/encrypted-usage.md) for Claude Code, Codex,
Cursor, Claude Desktop and custom clients. The hooks are optional. The
connector requires no dashboard password or recovery code.

## Model prices

The private dashboard fills missing costs in the browser with standard USD text
API estimates. It keeps the signed event, supplied cost and import fingerprint
unchanged. Missing cache counts assume base input prices. Known cache reads and
writes use separate rates, with the standard short duration for writes. The
estimate excludes subscriptions, negotiated discounts, tool fees and storage.
The public demo applies the latest rates to fictional usage.

Softa runs `portal/encrypted/container/prices.py` on startup and at midnight UTC.
It checks [LiteLLM](https://docs.litellm.ai/docs/proxy/model_cost_map) against
[Models.dev](https://github.com/anomalyco/models.dev) and retries failures after
six hours. Both feeds must agree on base rates. The updater reads public catalogs
only. Allow HTTPS access to `raw.githubusercontent.com` and `models.dev`.
The versioned file lives at `/data/pricing/catalog.json`, separate from account
storage. Back it up with the volume. Only the public catalog is served at
`/prices.json`. The browser uses the bundled snapshot until a valid update loads.

Rate history begins on December 15, 2026. Version dates reflect successful UTC
observations. A missed day stays unpriced. Check the catalog's `checked` date
and the dashboard's pricing disclosure for coverage. The local development
server uses the bundled snapshot.

## Development

Use Node 24 and run `npm ci` then `npm run dev` to preview the public website.
The public build uses `npm run build` and writes `dist/`. A static preview alone
cannot provide encrypted workspaces. For an isolated full-stack check on a
Linux amd64 Docker host run `bash portal/encrypted/test-integration.sh`. It
uses synthetic accounts and a fresh, local-only test volume.

## Production

See the [deployment checklist](docs/softa-deployment.md), [Softa project guide](docs/SOFTA_HOSTING.md),
[version 2 contract](softa-hosting.yaml) and [Vault source record](vault/UPSTREAM.md).
The public site on Vercel links to the Softa origin for private workspaces.
No privileged credentials belong in the public frontend.

## Local Memory

The separate Memory installation uses
`ghcr.io/surstor/surstor-memory:0.2.0-alpha.3-mcp.1`. Update its installation
panel alongside the Memory release and MCP Registry instructions.
