# Deploying SurStor_Website on Softa

The [project standard](SOFTA_HOSTING.md) is the original panel export. The
[release contract](../softa-hosting.yaml) targets `Sebpereira33/SurStor_Website`
on `main` for the **SurStor_Dashboard** project.

## What runs

The previous Vercel setup builds a Vite app into `dist` and runs four functions.
The [Dockerfile](../Dockerfile) builds from the lockfile and source, ignoring the
checked-in `dist`, local settings and dependencies. It runs the tests during
build. The final stage contains Node 24, the rebuilt assets, the routing config
and the server files. Node uses built-in modules at runtime.

[server.mjs](../server.mjs) listens on port 8080. It serves only built files and
the application paths from `vercel.json`, and adapts the existing handlers for
`/api/dashboard-config`, `/api/agent-session`, `/api/check-connection` and
`/api/events`. The service runs as UID/GID 10001 with a read-only root, logs to
stdout/stderr and drains requests on SIGTERM. Two stateless replicas can roll
independently. There is no worker or local persistent state.

`GET /healthz` identifies the running commit and checks that the web process
started with a built entry page and loaded handlers. The site and sample
dashboard can run before configuration. Personal data and reporting require
Supabase. Readiness does not prove that those external services are reachable.

## Before the first push to main

1. In **SurStor_Dashboard → CI/CD → Check a contract**, the organization must
   validate the exact root `softa-hosting.yaml`. Confirm one image named
   `website`, one service named `web` and sufficient quota for a rolling update.
   A push to main can also trigger an existing Vercel deployment.
2. Confirm outbound DNS and HTTPS from the web workload to the chosen Supabase
   project. The server calls the project's Auth and REST endpoints. If blocked,
   stop and ask Softa for outbound HTTPS support before releasing. Do not route
   private requests through another host.
3. Use a separate Supabase project for preview data. For an existing workspace,
   check its migration history. For a fresh one, apply all six
   [SQL migrations](../supabase/migrations/) once in filename order in Supabase.
   The files target an external managed schema and include one-time setup.
   No schema change is introduced here. This release does not rerun SQL on pod
   startup or create a second PostgreSQL service. Supabase owns database backups.
4. Allow the exact return address
   `https://surstor-dashboard-surstor.testing.lt/dashboard/personal` in the
   chosen Supabase project before testing sign-in. Keep existing production URLs.
   For GitHub sign-in see [provider setup](github-sign-in.md). The OAuth callback
   belongs to the chosen Supabase project. GitHub credentials stay in Supabase.

## First release

After the first release, open **Workloads → web → Environment variables**.
Use the following settings for the same Supabase project on both replicas.

| Name | Panel setting | Purpose |
| --- | --- | --- |
| `SUPABASE_URL` | Plain HTTPS URL | Project origin |
| `SUPABASE_PUBLISHABLE_KEY` | Public client key | Browser sign-in and workspace access |
| `SUPABASE_SECRET_KEY` | **Secret** | Server-only reporting and session signing |

For legacy projects use `SUPABASE_ANON_KEY` in place of the publishable key and
`SUPABASE_SERVICE_ROLE_KEY` as the **secret** in place of the secret key.
Choose one of each pair. Never use a privileged key as a browser key or a
`VITE_` variable. Keep it out of Git, build arguments, logs and support messages.

Open [the starter address](https://surstor-dashboard-surstor.testing.lt/)
after the rollout. Check the version at `/healthz`, direct navigation to
`/dashboard/personal`, successful sign-in and a token check from an isolated
test account. The upload guide sets `SURSTOR_USAGE_URL` on the client. Existing
clients must select the intended host explicitly. Verify a test upload, retry
and workspace isolation before allowing real data. Reverting to a previous
image in Softa leaves the Supabase schema and stored records intact.

## Reproduce the build

Run from a clean checkout on a Linux amd64 Docker host.

```sh
docker build --platform linux/amd64 --target runtime --build-arg APP_VERSION="$(git rev-parse HEAD)" -t surstor-website:check .
docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp -p 127.0.0.1:8080:8080 surstor-website:check
```

In a second terminal run `curl -f http://127.0.0.1:8080/healthz`. To test
without Docker use Node 24, `npm ci`, `npm run build`,
`node --test --test-concurrency=1 tests/*.test.mjs` and `npm start`.
The tests use a loopback HTTP server, synthetic data and an in-memory database.
