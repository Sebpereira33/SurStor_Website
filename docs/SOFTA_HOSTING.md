# Softa Hosting: project SurStor_Dashboard

> Made by the Softa Hosting panel on 2026-12-13 (release 0.1.0) for the coding agent of the repository that
> deploys this project: what the panel knows of the project, then the platform's rules (the project standard).

## This project

Created in the panel (namespace `surstor-surstor-dashboard`). Its services come from the repository: the panel builds the
images and makes a workload for each service of `softa-hosting.yaml` **version 2** (the standard, §2b) on every
push to the branch.

Repository `Sebpereira33/SurStor_Website`, branch `main`: no `softa-hosting.yaml` on the branch yet.

Starter address: `https://surstor-dashboard-surstor.testing.lt` — routed to the service named `web` (else the first with a port)
after the first successful release. The organization adds its own domains in the panel.

### Services now

None yet: the first release makes them.

---

# The Softa Hosting project standard

> For every project hosted on Softa Hosting, and for the agents that build them. A project that
> follows it is built, deployed, rolled back, migrated, watched and backed up by the panel with no
> special cases. Owned by Softa Hosting's architect; projects ask for changes, the platform grows by
> features any project can use — never by one project's exceptions.
>
> Platform status (2026-10-11): everything below works on hosting.softa.lt — builds run on build
> nodes, push to the platform's own registry (a login per build) and deploy on push. For an agent
> preparing a repository: the panel gives a copy of this standard with the project's own workloads
> (the project's CI/CD tab → "Set up with an AI agent"), and checks a contract before it is pushed.

## 1. In one page

**Two kinds of project.** A project Softa set up deploys its images into workloads that exist (contract
version 1, §2). A project **created in the panel** (Projects → New project) declares its services, and the
panel makes and updates its workloads from them (version 2, §2b). The rest of this standard applies to both.

1. **Repository**: a `Dockerfile` per image, a `softa-hosting.yaml` at the root (§2), nothing secret
   committed — not in files, not in build arguments.
2. **Image**: a non-root user, a port above 1024, logs on stdout/stderr, writes only to volumes or
   `/tmp`, `ARG APP_VERSION` to know which commit it is (§3).
3. **Workloads** (version 1) exist before the first deploy (a Deployment or StatefulSet made by its owner), with
   stable container names, a **readiness probe**, resource requests and limits, a restricted security
   context, and passwords from Secrets by reference (§4).
4. **Migrations**, when the project has them, run as an **init container** of the app with the
   app's image, listed as a deploy target: app and migration roll out together. They are idempotent, safe to run concurrently and
   backward compatible — the panel rolls images back, never schemas (§5).
5. **Data** lives on volumes (backed up from point-in-time snapshots), never on `emptyDir`; databases
   take their password from a Secret, so the panel can dump them (§6).
6. **Network**: one Service per port; domains through the panel; own NetworkPolicies only with the
   allowances in §7.
7. **Releases**: push → build → (the commit's GitHub checks pass) → deploy → watched → reverted
   automatically if the new pods fail; deploying an earlier build is the way back (§8).

**Required or recommended.** Required — the panel cannot deploy or revert safely without them: the
contract's names matching the project's workloads, nothing secret in the repository, a readiness
probe, a non-root image that writes only to volumes or `/tmp`. Everything else is **recommended**:
the better way for most projects, never a reason to stop. A project that differs for a sound reason
(for example one replica because its database is a single file, §4) deploys as it is; an agent
preparing it writes the difference and the reason in the project's docs and goes on.

## 2. The contract: `softa-hosting.yaml` (version 1)

```yaml
version: 1
branch: main                      # pushes to this branch build (default main)
builds:                           # 1–5 images
  - name: web                     # image name: a-z, 0-9, -
    context: .                    # what BuildKit sees — keep private files outside it
    dockerfile: Dockerfile        # repository-relative (default: the context's own Dockerfile)
    target: runtime               # optional multi-stage target
    args:                         # optional, ≤ 10: build arguments from the build itself
      APP_VERSION: commit         #   commit | commit-short | branch | repository
deploy:                           # optional, ≤ 10 targets; absent = build only
  - workload: Deployment/web      # Deployment/, StatefulSet/ or DaemonSet/ <name> in the project
    container: app                # a container …
    image: web                    #   gets this build's image
  - workload: Deployment/web
    container: migrate            # … or an init container: same image, same rollout
    image: web
```

* Strict: unknown fields, paths leaving the repository, duplicate names and unknown images are
  errors, shown on the repository in the panel. Fix and push; nothing builds until then.
* `args` take **only** the four values above — the commit (40 characters), its first 12, the
  branch, or the repository (`owner/name`). No literal values: build arguments end up in the image's
  history, so anything secret or environment-specific belongs in a Secret or ConfigMap at run time.
  `BUILDKIT_*` and `SOURCE_DATE_EPOCH` are BuildKit's own and refused.
* Every image is labelled `org.opencontainers.image.revision` (the commit) and
  `org.opencontainers.image.source` (the repository) — no configuration needed.
* Deploy targets are checked against the project's workloads as soon as the repository is shown
  (missing workload, unknown container — the panel lists the containers it has), and again before
  any deploy: a wrong target stops the deploy before anything rolls out.
* Linking a repository builds nothing; the next push (or *Build now*) does. The newest queued commit
  of a repository wins (older queued ones are cancelled). One build per organization runs at a time.
  A push builds a commit once; *Build now* builds it again after a failure.

## 2b. Version 2: services (projects created in the panel)

```yaml
version: 2
branch: main
builds:
  - name: app
    context: .
    args: { APP_VERSION: commit }
services:                         # 1–10; each becomes a workload the panel makes and updates
  - name: web                     # a-z, 0-9, -; starts with a letter; at most 40 characters
    image: app                    # one of the builds
    port: 8080                    # where it listens (1024–65535); a service with a port is reachable
    command: [node, server.js]    # optional: the image's own command otherwise
    args: []                      # optional
    replicas: 2                   # 1–3 (default 1)
    resources: { cpu: 250m, memory: 256Mi }   # what it needs (default 250m, 256Mi); limits: CPU twice, memory the same
    env: { NODE_ENV: production } # public settings only — secrets are set in the panel (§4)
    ready: { http: /healthz }     # required with a port: a path answering 2xx/3xx, or { tcp: true }
    migrate: [node, migrate.js]   # optional: runs before each new pod, with the same image (§5)
  - name: worker                  # no port: a worker
    image: app
    command: [node, worker.js]
    ready: { minReady: 30 }       # a release that keeps running this long is ready (default 30)
  - name: db
    image: postgres               # a build: FROM postgres:17-alpine in this repository
    port: 5432
    ready: { tcp: true }
    volume: { path: /var/lib/postgresql/data, size: 5Gi }   # one per service, one replica; it only grows
```

* **Each push** builds the images and makes the services what the contract says: new ones are created,
  changed ones updated, removed ones deleted — **their volumes are kept** (deleting the project removes them).
  Every release is checked by the cluster before anything is written, watched, and reverted when its new
  pods fail; a service's **first** release is left as it is when it fails, so its logs say why.
* **The panel writes every workload from one template** — the rules of §3 and §4 are built in: non-root,
  no privilege escalation, no capabilities, `RuntimeDefault` seccomp, no ServiceAccount token, a writable
  `/tmp`, the volume at its path (group 10001 may write it, whatever the image's user). The image must run as a
  non-root user and listen on 1024 or above; a root image does not start.
* **Names**: a service with a port is reachable inside the project at `http://<name>:<port>` (one Service per
  service, the same name); the container is named like the service (the panel's logs and variables use it).
* **Secrets and settings set in the panel** (the project → Workloads → the service → Environment variables)
  stay across releases and win over the contract's `env` of the same name. A migration gets the service's
  variables as they are at each release.
* **Domains**: a project created in the panel may have a starter address in the platform's zone, routed to the
  service `web` (else the first with a port) after its first successful release; its own domains are added in
  the Networking tab.
* **Bounds**: the organization's project quota (CPU, memory, pods, volume storage) holds every service
  together — a rolling release briefly runs one more pod per service. Volumes are `ReadWriteOnce`: a service
  with a volume runs one replica and is replaced (stop, then start) on each release.

### What a build can and cannot do

A build runs the **Dockerfile — nothing else**: rootless BuildKit in an isolated pod on a build node.

* **It gets** the commit's files (an archive of the commit: no `.git`, no history, **no git
  submodules**, **Git LFS files only as pointers** — what the build needs must be in the repository
  itself), the internet (public base images and packages), and the build arguments above. Only
  what is **committed**: a `docker build` on a laptop also sees untracked and ignored files of the
  working tree (a local `.env`, a generated file) — the panel's build never does.
* **It never gets** the LAN or the cluster (no `FROM registry.softa:5000/…`, no LAN servers — base
  images come from public registries or are built in the same Dockerfile), nor any credential or
  secret (no private package index or private repository: vendor what is needed, or ask Softa
  Hosting for a general capability).
* **Literal build arguments do not exist.** Public build-time configuration — values that end up in
  the browser anyway, like Next.js `NEXT_PUBLIC_*` or Vite `VITE_*` — is committed in the repository:
  an `ARG` default in its Dockerfile (`ARG NEXT_PUBLIC_API_URL=https://api.example.com`), or
  `.env.production` in the app's directory. Secrets never. **A Dockerfile with `ARG X` followed by
  `ENV X=$X` needs the `ARG` default**: built without a value, that `ENV` line defines X as an
  empty string, and Next.js and Vite read `.env.production` only for variables not already
  defined — the browser code then silently falls back to whatever the app uses when X is empty.
* **Limits**: 2 CPUs, 4 GiB of memory, 20 GiB of disk and 30 minutes per build; images are
  `linux/amd64`. Paths in the contract use letters, digits, `. _ @ + -` and single spaces between
  words (`context: Web Frontend`) — no commas, `=`, tabs or other characters.
* While no build node is ready (maintenance), builds wait in the queue and start by themselves; a
  build that fails because of the platform says so — then *Build now* again.

### From build scripts to the contract

* Each `docker build [-f FILE] [--target T] CONTEXT` → one `builds` entry: `context: CONTEXT`,
  `dockerfile: FILE` (both repository-relative; the default file is `CONTEXT/Dockerfile`), `target: T`.
* `--build-arg NAME=$(git rev-parse HEAD)` → `args: {NAME: commit}`; with `--short` →
  `commit-short`; the branch → `branch`. Any other build argument → an `ARG` default in the
  Dockerfile or a committed file (above); a secret one → stop and ask. A script that reads such
  values from a local, uncommitted `.env` was the only thing giving them to the build: commit the
  public ones, or the panel's image is built without them.
* Anything a script runs before `docker build` (generating code, compiling assets, downloading
  files) → a stage of the Dockerfile.
* `docker push` and `kubectl rollout restart` → nothing to do: the panel pushes each image by digest
  and updates every deploy target. One `deploy` entry per container that runs the image — one image
  often serves several workloads (an API and its worker, each with its own command).
* The workloads must exist (made once by their owner). From the first deploy on, the panel owns
  their **image** fields: the manifests in git keep the old image as history — re-applying them as
  they are would put the old image back. `:latest` tags and `imagePullPolicy: Always` are no longer
  needed (a deploy sets an exact digest).

## 3. Images

* `USER 10001` (any numeric non-root id); listen on 1024 or above; one process per container; handle
  SIGTERM (finish requests, then exit) within the pod's grace period.
* Read-only root filesystem friendly: write to volumes, `/tmp` or an `emptyDir` you mount.
* Logs on stdout/stderr, one line per event (the panel shows and streams them).
* Know your version: `ARG APP_VERSION` (from `args`), then `ENV APP_VERSION=$APP_VERSION` or bake it
  into a file; show it in a health or about endpoint. Never `dev` in production.
* Keep the build context small (`.dockerignore`); pin base images by digest
  (`FROM python:3.12-slim@sha256:…`): a laptop reuses the base it cached once, the panel pulls the
  tag on every build — without a digest, the tag moving changes the OS and runtime under the app
  with no commit. Bump the digest deliberately, like any dependency.
* Images run with **no extra privileges**: no root, no capabilities, no host access. The namespace
  may enforce PodSecurity "restricted".

## 4. Workloads

The panel deploys **images into existing workloads**. Each workload's **environment variables and
secrets** are set in the panel by the organization's developers and admins (Workloads → the workload →
Environment variables). Everything else about a workload — volumes, probes, new containers, new init
containers — is changed by its owner through the project's manifests. A repository can therefore
never widen its own permissions.

* **Kinds**: Deployment (stateless), StatefulSet (stable storage per replica), DaemonSet (rare).
* **Container names** are deploy targets: keep them stable; unique within the pod (regular and init
  containers share one namespace of names).
* **Readiness probe — required.** Rollouts are judged by readiness: without one, a broken release
  looks healthy and is never reverted. Liveness probes only for genuine hangs, with a generous delay.
  A workload with no port (a queue worker): `minReadySeconds` (for example 60) on its Deployment
  instead — a release that crashes within that time is then a failed rollout — or an exec probe if
  it writes a heartbeat file.
* **Resources**: requests (what it needs) and limits (memory ≥ its peak). Larger resources are asked
  for in the panel.
* **Rollouts** (recommended): web workloads `replicas ≥ 2`, `maxUnavailable: 0`, and a
  PodDisruptionBudget for zero-downtime deploys; set `progressDeadlineSeconds` above your slowest
  migration (§5).
* **A single writer** — an app whose database is a file on its own volume (SQLite, an embedded
  store) on a `ReadWriteOnce` volume — runs **one replica with `strategy: Recreate`**: two pods
  cannot mount the volume, and two writers would corrupt it. That is the correct shape, not a
  shortfall: each deploy is a short pause (the old pod stops, the new one starts), and the panel
  watches and reverts it like any other. Moving to a database server is the project's choice, never
  a precondition of the contract.
* **Security context**: `runAsNonRoot: true`, `allowPrivilegeEscalation: false`,
  `capabilities: {drop: [ALL]}`, `seccompProfile: {type: RuntimeDefault}`. No `hostPath`,
  `hostNetwork`, privileged containers.
* **Configuration** from env vars and ConfigMaps; **secrets** from Secrets by reference
  (`valueFrom.secretKeyRef`, or files of a mounted Secret). Never a password written into a manifest:
  it ends up in git, and the panel never shows a value set outside it (by design).
* **Setting them in the panel:**
  - a plain value is visible to developers and admins;
  - a secret is never shown again once saved. Each value is a Secret of its own, kept with the
    workload's revisions, so a rollback gets the old value back.
  - Saving rolls the workload out and is reverted automatically if the new pods fail.
  - Values from ConfigMaps and Secrets the workload already uses stay as they are; a variable set in
    the panel wins over a key of the same name. An agent that needs a secret value asks the
    organization to set it there. Values never go into the repository or a build argument.

## 5. Migrations

**Without migrations**: an app that only creates what is missing when it starts (`CREATE TABLE IF
NOT EXISTS`, an ORM's create-all) and runs as one replica needs no init container — nothing to add,
nothing to list. The init container below is for real schema changes, or several replicas that
would otherwise race to make them. Add it when the project first needs one (its owner adds the
container to the manifests, then the deploy target to the contract).

* An **init container** (`migrate`) in the app's pod, running the **app's image** with the migration
  command, listed in `deploy` beside the app container. Each new pod migrates before it starts, so
  code and schema arrive together; the panel sets both images in **one rollout**.
* **Idempotent and concurrency-safe**: with several replicas, several pods start the migration at
  once — use the tool's lock (most take a database lock) or an advisory lock.
* **Several workloads on one schema** (an API and its worker): the panel rolls out a release's
  targets together, never one after another. Give each workload that reads the schema the same
  `migrate` init container (each listed in `deploy`): with the lock, the first migrates, the others
  wait, and no pod runs new code on the old schema. Migrating inside one app's start-up instead
  leaves the others free to start first.
* **Backward compatible** (expand → contract): a release only adds (columns, tables, nullable or
  defaulted fields) so the previous release still runs on the new schema; removing comes in a later
  release, once nothing uses it. This is what makes rollbacks safe.
* **Failure**: a migration that fails (exit ≠ 0, crash loop, image error) fails the deploy and the
  panel restores the previous images of the app and the migration. **It never runs a downgrade** —
  a migration that succeeded stays applied. If the new app then fails, the previous release runs on
  the new schema: that is why migrations must be backward compatible. Recovery beyond that is a
  human decision (restore a dump, write a fix-forward migration).
* Long migrations: set the workload's `progressDeadlineSeconds` above their duration, or the
  rollout counts as stuck and is reverted.
* A once-per-release step (run exactly once, before any pod) is not an init container's guarantee;
  a release phase is planned as its own feature — until then, make the migration safe to repeat.

## 6. Data and backups

* Persistent data on **volumes** (PersistentVolumeClaims of the cluster's Ceph classes): backed up
  daily from point-in-time snapshots once the project's schedule is on and saved. Data on
  `emptyDir` is lost with its pod and is flagged in the Backups tab.
* **Databases** (MariaDB, MySQL, PostgreSQL, official or Bitnami images) are found by the panel and
  dumped daily or on demand — when their container takes its password from a Secret. Optionally a
  read-only `backup` user (the Backups tab shows the grants). Dumps restore as files into a new
  volume; importing them is a deliberate step.
* Restores never overwrite a live database; volume restores in place stop the workload, take a safety
  backup and are reversible.

## 7. Network

* One Service per exposed port; domains are added and routed in the panel's Networking tab.
* By default the panel isolates each project: pods reach their own namespace, DNS, the ingress and
  the backup server — not other projects or the cluster's systems.
* A project may keep **its own NetworkPolicies** instead (a deny-all baseline with explicit
  allowances). Then it must also allow, besides its own traffic:
  - ingress-nginx → its web ports;
  - pods labelled `hosting.softa.lt/backup-run` → its databases (dumps) and → namespace
    `softa-hosting-backups` port 8000 (uploads);
  - DNS (kube-system, port 53).

## 8. Releases and rollback

* A push to the branch builds the images (rootless BuildKit on a build node, isolated, no
  credentials but a one-repo read-only token used once and a push login for its own path), pushes
  them by digest under the organization's own path in the platform's registry, and
  — with automatic deploys on — updates every deploy target, one rollout per workload, as the
  organization's own identity.
* **The checks gate** (on for newly connected repositories): an automatic deploy waits until the
  commit's checks on GitHub — its CI — have passed; a failed check holds it until a re-run passes
  (6 hours at most), a commit without checks deploys, and an older commit never deploys over a newer
  one. A person's Deploy goes ahead of the checks. The project's CI is then part of its release: a
  flaky or date-bound test holds every automatic deploy until it is fixed.
* New pods are watched; if they fail (crash loops, image errors, not ready in time), the previous
  images come back automatically. A newer deploy is never undone by an older one's revert.
* **Rollback** = deploy an earlier build from the panel. It restores images only — not schemas
  (§5), not manifests, ConfigMaps or Secrets changed outside the panel.
* Every deploy is in the project's Changes and the organization's audit log, with the build, the
  commit and the image digests before and after.

## 9. Adapting the standard

Every rule here exists so that the panel can act safely without knowing the project. When a project
needs something the standard does not offer, it asks Softa Hosting for a **general** capability
(described for any project), not an exception for itself — that is how init-container deploys,
build metadata and database dumps arrived.
