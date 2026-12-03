# How to Run ChannelSync

## 1. Docker Dev (Recommended)

**Prerequisite:** [Docker Desktop](https://www.docker.com/products/docker-desktop/) or Docker Engine with [Compose v2.24+](https://docs.docker.com/compose/releases/release-notes/).

From the project root:

```bash
docker compose -f compose.dev.yml up --build   # first run (builds images)
docker compose -f compose.dev.yml up          # later runs
```

- **UI Dashboard**: http://localhost:5173
- **Backend API (GraphQL)**: http://localhost:4000
- **OAuth callbacks, Shopify and Meta** (only if configured): http://localhost:4001

Source is bind-mounted for hot reload. The database is SQLite at `/data/dev.db` on the `sqlite-data` volume. On every backend start the container runs migrations and an idempotent demo seed automatically. Only this development setup opts into `ALLOW_DEMO_SEED=true`; the web seed mutation still requires an authenticated administrator.

Demo accounts: see [Demo Logins](#7-demo-logins) below.

**Stop:** `Ctrl+C`, or `docker compose -f compose.dev.yml down`.

**Reset the database** (wipes the volume; next `up` re-migrates and re-seeds):

```bash
docker compose -f compose.dev.yml down -v
```

**Logs:**

```bash
docker compose -f compose.dev.yml logs -f backend
```

**Password reset:** the local setup does not send email by default. Use **Forgot password?** and copy the one-time link from the backend log. To receive actual email, configure SMTP variables in `backend/.env`; use a verified sender and never commit those credentials. Local accounts are stored in SQLite, so a reset only affects the database used by that backend.

**One-off backend commands** (working directory inside the container is `/app`):

```bash
docker compose -f compose.dev.yml exec backend bun run prisma:generate
docker compose -f compose.dev.yml exec backend bun scripts/seed-demo.ts
```

The dev image has no Node; scripts that use `tsx` locally should be run as `bun scripts/<file>.ts` (e.g. `bun scripts/bootstrap-admin.ts`, `bun scripts/register-shopify-app.ts`).

**Env:** Compose loads `backend/.env.example` (dev defaults), then `backend/.env` if present (overrides). `DATABASE_URL`, `PORT`, and `SHOPIFY_OAUTH_PORT` are always set by Compose. A fresh clone needs no env setup. To customize (e.g. Shopify), copy and edit:

```bash
cp backend/.env.example backend/.env
```

The frontend gets `VITE_GRAPHQL_URL=http://localhost:4000/` from Compose.

**Caveats:**

- Docker and [Quick Start](#2-quick-start-one-command) both use ports 4000 and 5173 — stop one before starting the other.
- The Docker DB (volume) and the non-Docker DB (`backend/prisma/dev.db`) are separate.
- On startup and daily at 02:00 UTC the backend syncs every connected Shopify store and Meta ad account. Change the time with `SYNC_SCHEDULE` (cron syntax, UTC) or set it to `off`.
- The OAuth callback server (Shopify and Meta) starts only when `API_PUBLIC_URL` is set in `.env`. `SHOPIFY_OAUTH_PUBLIC_URL` is the older name and still works.
- `FRONTEND_ORIGIN` is the only browser origin allowed to call the API, so the dev UI must be opened at that address (`http://localhost:5173` by default). Leave it empty to allow any origin.
- After changing `package.json` dependencies, rebuild: `docker compose -f compose.dev.yml up --build`.
- **Windows:** keep the repo inside the WSL filesystem (not `/mnt/c`) or file watching may not trigger hot reload. macOS Docker Desktop generally works.

---

## 2. Quick Start (One Command)

From the project root:

```bash
make run
```

This runs the setup script first, then starts both services:
- **UI Dashboard**: http://localhost:5173
- **Backend API**: http://localhost:4000

In this local setup, **Forgot password?** prints a reset link to the backend terminal unless SMTP is configured. Each local database has its own accounts.

The setup step is idempotent, so re-running it costs nothing.

---

## 3. Setup Only (First Run)

`make run` handles setup for you, but you can run it on its own:

```bash
make setup
```

This writes `backend/.env` and `frontend/.env`, installs dependencies, generates
the Prisma client, applies migrations to `backend/prisma/dev.db`, and seeds the
demo environment. Existing values in those `.env` files are never overwritten,
so re-running is safe.

See `backend/.env.example` for what each variable does. Per-service setup: `cd backend && make setup` or `cd frontend && make setup`.

---

## 4. Or Run in Two Separate Terminals

Run `make setup` once first, then:

### Terminal 1 — Backend
```bash
cd backend
bun run dev
```

### Terminal 2 — Frontend
```bash
cd frontend
bun run dev
```

---

## 5. Seed Demo Data (Optional)

Setup already seeds the demo environment. To re-load it, click the **"Seed Demo Data"** button in the sidebar footer, or run:

```bash
cd backend
ALLOW_DEMO_SEED=true bun run seed:demo
```

Existing local setups must re-run `make setup` from the repo root to backfill
ALLOW_DEMO_SEED. Without that explicit development flag, seeding fails closed.

### GraphQL fuzz tests

From the repository root, run:

```bash
cd backend
npm ci
npx prisma generate
npm run test:fuzz
```

The suite creates, migrates, and removes a temporary SQLite database with
fixture accounts. It sends malformed variables through the GraphQL HTTP
endpoint and checks the response and database contents after each request.
The pull request workflow runs the same command.

The default seed is `93`. A failure prints its seed, case ID, account, GraphQL
operation, and variables. Use the same checkout and substitute the values from
the failure to rerun it from `backend`:

```bash
GRAPHQL_FUZZ_SEED=93 GRAPHQL_FUZZ_CASE=resolver.updateClient.timezone npm run test:fuzz
```

Omit `GRAPHQL_FUZZ_CASE` to rerun the whole suite with that seed.

### Playwright end-to-end tests

The suite in `e2e/` drives the real app in headless Chromium: the backend on a
fresh SQLite database plus the Vite frontend. Playwright starts both servers
itself, so nothing needs to be running first.

```bash
cd e2e
npm ci
npx playwright install --with-deps chromium
npx playwright test
```

The first run migrates and demo-seeds a database under `e2e/.tmp/`. Every run
starts clean; set `E2E_REUSE_DB=1` to keep the database between local runs, and
`E2E_REUSE_SERVER=1` to attach to servers you started yourself. The suite never
calls Shopify, Meta, Klaviyo or Omnisend: the backend runs with a guard that
rejects and logs any outbound request, and the run fails if one was attempted.

The [UAT script](docs/testing/uat.md) covers the manual pass for agency staff.

---

## 6. Shopify Setup in the Browser

Admins connect stores under **Settings → Connections**; no per-store CLI step is
required. The backend exposes the values to paste into the Shopify Dev Dashboard
through the admin-only `shopifySetup` GraphQL query.

### Environment

| Variable | Purpose |
| --- | --- |
| `SHOPIFY_OAUTH_PUBLIC_URL` | Public HTTPS origin that reaches the OAuth server (for example a tunnel or the production proxy). Enables the install server and all callback/webhook URLs. |
| `SHOPIFY_OAUTH_PORT` | Local port for the OAuth server (default `4001`). |
| `SHOPIFY_APP_CLIENT_ID` / `SHOPIFY_APP_CLIENT_SECRET` | Credentials for one agency-wide public/unlisted Shopify app. When both are set, stores can be connected without entering custom app credentials. |
| `SHOPIFY_REQUEST_ALL_ORDERS` | Set to `true` to request Shopify's `read_all_orders` scope on install or re-approval after Shopify approves it for the app. Defaults to off. Without the scope, order history sync covers the orders Shopify exposes from the last 60 days. |
| `FRONTEND_PUBLIC_URL` | Admin UI origin used for OAuth callback redirects. If empty, the existing `FRONTEND_ORIGIN` is used. Without either, callbacks return plain text. |
| `CREDENTIAL_ENCRYPTION_KEY` | Encrypts app secrets and access tokens at rest. Keep it stable across backups. |

With `SHOPIFY_OAUTH_PUBLIC_URL=https://sync.example.com`, configure the platform app
in the Shopify Dev Dashboard with:

- **App URL**: `https://sync.example.com/shopify/install`
- **Allowed redirection URL**: `https://sync.example.com/shopify/callback`
- **App uninstalled webhook**: `https://sync.example.com/shopify/webhooks`
- **Compliance webhooks** (same URL): `customers/data_request`, `customers/redact`, `shop/redact`

The app requests `read_orders,read_products,read_inventory,read_reports`. A public
app must pass Shopify review, and `read_orders` requires Shopify's protected
customer data approval before it can be installed on non-development stores. A
per-store custom app (created by the store owner in their own admin) works without
public-app review; admins paste that app's client ID and secret into the connect
form. `npm run shopify:register` remains available as an optional operations tool
but is not required by the browser flow.

Webhook behaviour:

- `app/uninstalled` clears the store token.
- `shop/redact` erases the store's orders, metrics and data requests and clears the token. If the store still has a token Shopify accepts (it was installed again), the erasure is ignored.
- `customers/data_request` records a request and alerts the team. A manager downloads the export (orders, totals and refunds stored for that customer; ChannelSync stores no names, emails or addresses) and marks it sent.
- `customers/redact` unlinks the customer from their orders and removes them from recorded data requests. Order totals stay in reports.

Refund amounts imported before migration `20261120000800` are not linked to their orders. After deploying a release that includes the backfill script, run it once so customer data requests account for them. On a production Docker deployment, run `sh scripts/production.sh exec backend node dist/scripts/backfill-refund-links.js` from the repository root. In development, run `npm run shopify:backfill-refund-links` in `backend/`. Once a refund amount is linked, it appears in the export if its order is stored. If the order is not stored, the order goes on the manager's review list instead. Shopify may not answer for refunds on orders older than it exposes (60 days without `read_all_orders`), so those can stay unlinked. The script prints how many, and it is safe to run again.

To test these flows against a real development store, see [docs/shopify-privacy-live-test.md](docs/shopify-privacy-live-test.md).

---

## 7. Demo Logins

Open http://localhost:5173 in your browser:

- **Admin**: `admin@example.com` / `admin1234`
- **User**: `user@example.com` / `user1234`

*(Tip: You can also use the **Quick Presets** tab in the login modal to switch between them with one click.)*

## 8. Production Docker (Single VPS)

First-time setup (domain, TLS, secrets, Meta app, optional Vercel frontend) is in
[SELF_HOSTING.md](SELF_HOSTING.md); `scripts/install.sh` writes the env files and
starts the stack. This section covers the operator commands that apply afterwards.
Use Docker Engine/Desktop with Compose v2.24+ and run them from the repository
root on a Linux shell.

Keep the encryption key stable and retain it with your secured backups. Changing
it makes existing stored credentials unreadable. With your own TLS proxy instead
of the bundled Caddy profile, the frontend binds to loopback only, on
`CHANNELSYNC_HTTP_PORT` (set it in Compose's root `.env`; do not publish it
externally), and the proxy's `/graphql` read/send timeouts must be at least 900s.
Longer jobs need an asynchronous job flow; a proxy timeout does not cancel an
import already running.

Set `API_PUBLIC_URL` to the API origin; OAuth redirect URIs are
`<API_PUBLIC_URL>/shopify/callback` and `<API_PUBLIC_URL>/meta/callback`. Set
`FRONTEND_ORIGIN` to the web app origin allowed to call the API. See
[SELF_HOSTING.md](SELF_HOSTING.md).

### Use the production command wrapper

Use `sh scripts/production.sh` for every production command. It always loads the
active volume selection from `.production-state/active.yml` when present, including
backup, restart and upgrade commands. Do not replace it with raw `docker compose
-f compose.prod.yml` after a restore: that would select the original volume.
Keep `.production-state` across updates, alongside your checkout. It contains
non-secret volume selections and maintenance tooling and is ignored by Git.
If the active selector is lost while the previous selection remains, the wrapper
refuses to fall back to the original. Losing the entire state directory loses that
protection; preserve it with your operator records.

Run maintenance in a persistent terminal (for example, tmux). HUP/INT/TERM release
the wrapper lock; SIGKILL or a host crash cannot. After an interruption, keep public
traffic disabled. Check `ps -ef` for the wrapper/maintenance script and any still
running Docker child commands; inspect `.production-state/operation.lock/pid` if
present. Never clear a lock while that operation or its children are still running.
Only after confirming they have exited, remove a stale lock:

```bash
rm -f .production-state/operation.lock/pid
rmdir .production-state/operation.lock
```

If `.production-state/selection.pending` exists, run
`sh scripts/production.sh recover-selection` (or the saved maintenance script).
If the journal is marked ready, it restores both pre-operation selectors, including
an absent original selector; otherwise the switch had not started or had completed,
and it only clears the journal. It prints the active volume. An incomplete ready
journal is refused and left in place for manual inspection. Ordinary commands refuse
until recovery completes. If no journal exists, the last switch completed or never
began; `.production-state/active.yml` names the selected volume (absent means the
original). Retain candidate volumes for diagnosis. Then run
`sh scripts/production.sh up -d --no-build --wait` and verify
health and expected data before reopening traffic. Keep the compatible code/image
for the recovered database; use the code rollback below if the release changed.

For a **first deployment**:

```bash
sh scripts/production.sh up -d --build --wait
sh scripts/production.sh ps
```

For existing data, follow the maintenance/upgrade steps below first. Startup runs
migrations, so it must not be used to experiment on an unbacked-up production DB.

The UI is at `http://127.0.0.1` on the default local port. `/graphql` reaches GraphQL;
`/shopify/*` and `/meta/*` reach OAuth. Backend ports are internal. Both services have healthchecks
and restart policies; nginx waits for healthy backend startup and re-resolves its DNS.
Docker reports unhealthy containers but does not restart them merely for being unhealthy.

The backend runs as UID 1000, enables WAL, runs migrations and starts the compiled
server. SQLite is `/data/channel-sync.db` on the selected production volume, separate
from development data. There is no automatic seed. Seeding requires an explicit
local-development opt-in, is always blocked in production, and web seeding always
requires an admin. The production UI hides demo presets and seed controls.

Register the intended account through Sign Up. Obtain its ID from the authenticated
query `{ me { id email } }` through `/graphql` (keep the token private), or use:

```bash
sh scripts/production.sh exec backend node --input-type=module -e 'import readline from "node:readline/promises"; import {prisma} from "./dist/src/prisma.js"; const input=readline.createInterface({input:process.stdin,output:process.stdout}); const email=await input.question("Exact signup email: "); input.close(); console.log(await prisma.user.findUnique({where:{email},select:{id:true,email:true}})); await prisma.$disconnect();'
sh scripts/production.sh exec backend node dist/scripts/bootstrap-admin.js <user-id> <exact-email>
```

Shopify registration uses `dist/scripts/register-shopify-app.js`; supply its secret
through your established secret workflow. After #17, platform ADMIN does not grant
organization access; provision membership through #21 or trusted operator tooling.

### Backup

Use a new filename each time. A live snapshot captures committed WAL data, but it
is not a maintenance-window rollback point while the application still takes writes.

```bash
BACKUP_NAME="channel-sync-$(date -u +%Y%m%dT%H%M%SZ)"
sh scripts/production.sh exec backend node scripts/production-backup.mjs "/data/backups/$BACKUP_NAME.db"
sh scripts/production.sh cp "backend:/data/backups/$BACKUP_NAME.db" "./$BACKUP_NAME.db"
```

Protect the file and matching encryption key, and transfer the snapshot to secured
off-host storage. Never copy only the live `.db` while writes are active.
See [SQLite's backup guidance](https://sqlite.org/backup.html).

### Upgrade in a maintenance window

Disable public traffic and wait for in-flight syncs to finish. Stopping the frontend
prevents new browser requests; pause any other writers or scheduled integrations.
Then stop the backend before the rollback snapshot so no later writes fall outside it.

```bash
(
set -eu
mkdir -p .production-state
cp scripts/production.sh .production-state/maintenance.sh
export CHANNELSYNC_REPO_ROOT="$PWD"
git -C "$PWD" rev-parse HEAD > .production-state/pre-upgrade-commit
sh .production-state/maintenance.sh stop frontend
)
```

Pause here. Confirm every known sync caller reports completion and any scheduled
writer is paused; inspect backend logs with
`sh scripts/production.sh logs --tail=100 -f backend` for errors. Logs alone do not
prove that no sync is active: this release has no active-job counter. If you cannot
establish completion from the callers, postpone the upgrade; do not stop the backend.
Once callers confirm completion, run the next block:

```bash
(
set -eu
export CHANNELSYNC_REPO_ROOT="$PWD"
PREVIOUS_COMMIT=$(cat .production-state/pre-upgrade-commit)
sh .production-state/maintenance.sh stop backend
BACKUP_NAME="pre-upgrade-$(date -u +%Y%m%dT%H%M%SZ)"
sh .production-state/maintenance.sh run --rm --no-deps --entrypoint node backend \
  scripts/production-backup.mjs "/data/backups/$BACKUP_NAME.db"
sh .production-state/maintenance.sh cp "backend:/data/backups/$BACKUP_NAME.db" "./$BACKUP_NAME.db"
test -s "./$BACKUP_NAME.db"
printf '%s %s\n' "$PREVIOUS_COMMIT" "$BACKUP_NAME.db" > .production-state/last-good-release
)
```

Verify the copied snapshot and its secured off-host copy before changing the checkout.
Record the snapshot filename with the previous revision. Obtain the reviewed release,
then rebuild/start it with the preserved maintenance tool:

```bash
sh .production-state/maintenance.sh up -d --build --wait
```

Verify login, expected data and integrations before restoring traffic. Writes after
this snapshot will be lost if you roll back. For a failed code/migration upgrade,
return to the previous code and **build it before restoring the snapshot**, so startup
does not re-apply the failed migration:

```bash
(
set -eu
export CHANNELSYNC_REPO_ROOT="$PWD"
sh .production-state/maintenance.sh stop frontend backend
read -r PREVIOUS_COMMIT PREVIOUS_SNAPSHOT < .production-state/last-good-release
git -C "$PWD" switch --detach "$PREVIOUS_COMMIT"
sh .production-state/maintenance.sh build
sh .production-state/maintenance.sh restore "./$PREVIOUS_SNAPSHOT"
)
```

The last command checks the file before making any switch. The maintenance tool is
outside tracked code and survives checkout of an older release without the wrapper.
Keep traffic disabled if verification fails; retain both volumes and diagnose before
reopening the application. A volume-selection rollback alone cannot undo migrations.

### Restore into a new volume

Use a maintenance window, stop traffic/other writers, and choose a verified snapshot.
Restoring discards any writes after that snapshot. Run:

```bash
sh scripts/production.sh restore "./channel-sync-REPLACE-WITH-RECORDED-FILENAME.db"
```

The wrapper fails immediately for missing/empty files. It creates a new volume,
refuses a nonempty target, copies only the snapshot, checks `PRAGMA quick_check` and
application schema, and sets ownership/modes. The original WAL/SHM files are not copied.
Only after validation does it stop the stack, record the previous volume selection,
atomically select the candidate and boot it. A failed copy/check never changes the
active selection and never issues `up` against an empty candidate. Failed candidates
may remain for diagnosis; they are not selected.

Verify login, expected data, health and WAL before restoring traffic. Every later
wrapper command automatically uses the selected volume. A second restore records
whichever volume was live immediately before it, including a prior restored volume.
For a **restore-only** rollback on the same compatible code:

```bash
sh scripts/production.sh rollback-volume
```

That chooses the recorded previous live volume, not an assumed default. It retains
the candidate for investigation. For a code/migration rollback, use the earlier
code-and-snapshot procedure instead. Production `down -v` is refused by the wrapper.

### Check persistence and WAL

Create an account/dataset, then restart without deleting any volume:

```bash
sh scripts/production.sh down
sh scripts/production.sh up -d --wait
sh scripts/production.sh exec backend node --input-type=module -e 'import {createClient} from "@libsql/client"; const db=createClient({url:process.env.DATABASE_URL}); console.log((await db.execute("PRAGMA journal_mode")).rows[0].journal_mode); db.close();'
```

Confirm the account/dataset remains and the command prints `wal`. Image build contexts
exclude local env/database files. Existing lockfile advisories remain separate follow-up:
Prisma/config/deepmerge-ts in migration tooling and source-map-js in frontend build tooling.
The frontend nginx runtime does not include Node build dependencies.

To run the operator regression checks with Docker and disposable fixture data:

```bash
sh tests/production-ops.sh
sh tests/production-signals.sh
sh tests/deploy-setup.sh
```

The Docker checks use a unique project and an ephemeral loopback port, exercise
rejected and schema-less snapshots, restored file ownership/mode, repeated
restore/rollback including the original volume, lost selection and stopped-app
backup. On exit they remove that project's containers, network, owned volumes and
image tags, and fail if any remain. The signal checks run the real wrapper with a
stubbed Docker CLI (no containers); run them with the Linux `/bin/sh` (dash) to
cover HUP/TERM lock release, selection-journal recovery and lock contention.
`tests/deploy-setup.sh` runs `scripts/deploy-api.sh` the same way against a temporary
app folder: the MCP sign-in key it makes, redeploying the running commit, the Caddy
recreate, and the steps that only warn. The `mcp` workflow runs it on every pull request.

### Automatic deploys from main

Every push to `main` deploys the hosted copy, API and frontend, to one Lightsail
server. `.github/workflows/deploy.yml` runs the backend tests, then sends a
`git archive` of the commit to the server over SSH. There `scripts/deploy-api.sh`
backs up the database to `/data/backups/before-<commit>.db`, replaces the code,
rebuilds the backend and frontend images, and waits for their healthchecks. If the
new release does not start, the previous release is put back. Migrations it already
applied stay applied, so restore the backup if the data must go back too. After a
good release it recreates Caddy if the Caddyfiles changed and starts the MCP server
(see [MCP server for Claude](#mcp-server-for-claude)). The workflow then checks that
`https://api.channelsync.movefwd.co/graphql` answers.

The server runs Caddy in split mode (`CHANNELSYNC_MODE=split` in the server's `.env`).
`CHANNELSYNC_DOMAIN` (api.channelsync.movefwd.co) serves the API, and
`CHANNELSYNC_APP_DOMAIN` (channelsync.movefwd.co) serves the frontend. The frontend
calls `/graphql` on its own domain, and its nginx forwards that to the backend.

Deploys happen without a maintenance window. A sync running at that moment is
interrupted and picked up again by the next scheduled run.

One-time setup:

1. On the server, add a dedicated deploy key that can only run the deploy script,
   by adding this line to `~/.ssh/authorized_keys`:

   ```
   restrict,command="sh ~/channelsync/scripts/deploy-api.sh" ssh-ed25519 AAAA... channelsync-deploy
   ```

   Make sure `scripts/deploy-api.sh` is on the server, and `rsync` and `flock` are
   installed.
2. In the GitHub repo, add these Actions secrets (Settings → Secrets and variables → Actions):
   - `LIGHTSAIL_SSH_KEY`: the deploy key's private key.
   - `LIGHTSAIL_TARGET`: `user@host` for the server.
   - `LIGHTSAIL_KNOWN_HOSTS`: the output of `ssh-keyscan <host>`, checked against
     the server.
3. In the server's `.env`, set `CHANNELSYNC_MODE=split` and
   `CHANNELSYNC_APP_DOMAIN=channelsync.movefwd.co`. Then point the app domain's DNS
   at the server. Caddy gets the certificate once DNS resolves.

### MCP server for Claude

How people connect Claude.ai, Claude Desktop and Claude Code, and what Claude may do, is in
[README.md](README.md#using-channelsync-from-claude).

The `mcp` service in `compose.prod.yml` runs the Apollo MCP Server from `MCP/`. It is
behind the `mcp` Compose profile, so a bare `up` (install, `restore`,
`rollback-volume`) does not start it and does not depend on it. A bare `down` also
leaves it running, so `restore` and `rollback-volume` stop it before switching the
data volume and start it again, warn-only, once the app is up. `deploy-api.sh`
builds and starts it by name after the app is healthy, then checks from the backend
container that it answers on `http://mcp:8000/mcp`. A failure there prints a warning
and leaves the app release in place. Caddy routes `/mcp` on `CHANNELSYNC_DOMAIN` to it.

Claude signs in through the backend: Caddy routes `/oauth/*` and
`/.well-known/oauth-authorization-server` on `CHANNELSYNC_DOMAIN` to `backend:4000`, and
Apollo accepts only access tokens the backend issued (`transport.auth` in `MCP/config.yaml`).
Both services get the same issuer and audience from `compose.prod.yml`, by default
`https://${CHANNELSYNC_DOMAIN}` and `https://${CHANNELSYNC_DOMAIN}/mcp`. The backend also needs
`MCP_OAUTH_SIGNING_KEY` in `.env.production`; without it, sign-in is off. The deploy makes
it (below). Keys, settings and
rotation are in [backend/docs/mcp-oauth-keys.md](backend/docs/mcp-oauth-keys.md). A Claude token
reaches only the root fields listed in `backend/src/mcp-allowlist.ts`: the reads behind the tools in
`MCP/operations`, plus `me` and `organizations`. The only mutation it can run is `tagEmailActivities`
(up to 50 emails per call): `SUGGEST` for anyone who can see the client, `APPROVE` for owners and admins
only. Details are in the backend doc above. `scripts/mcp-auth-gate.sh`
fails the `mcp`, `deploy` and `images` workflows if `MCP/config.yaml` loses `transport.auth`.

What `deploy-api.sh` does for MCP, so no one handles the key or runs commands on the server:

- **Signing key.** If `.env.production` has no `MCP_OAUTH_SIGNING_KEY` line, it makes an RSA
  key before any app container is recreated, the same way as "Make the first key" in
  [backend/docs/mcp-oauth-keys.md](backend/docs/mcp-oauth-keys.md). It writes the updated file
  with mode 600 and renames it over the old one, then prints
  `Created the MCP sign-in key in .env.production`. The key is never printed or logged. The
  deploy recreates the backend if the container lacks the key in the file. If startup fails
  after this deploy added a key, the deploy removes that key, tries to start the backend
  without it, and reports failure. A failed release still rolls back when the previous release
  is available. The deploy keeps existing keys. If `openssl` is missing or fails, or the file
  has an empty key line, it prints a warning and continues with sign-in off.
- **Caddy.** Caddy mounts its Caddyfile as a single file. The deploy replaces that file and the
  running container keeps reading the old one, so the deploy recreates Caddy whenever the
  Caddyfiles differ from the ones it was last recreated with (a checksum in
  `~/channelsync-releases/caddyfile.cksum`). A failure there prints a warning and keeps the
  release; the next deploy tries again.
- **Issuer inside the network.** `compose.prod.yml` gives Caddy a network alias of
  `CHANNELSYNC_DOMAIN`, so the MCP container fetches the issuer's metadata and keys from Caddy
  directly, without the server routing its own public address back to itself.
- **MCP.** Then it starts the MCP server as described above.

The first deploy after this reaches `main` runs the copy of `deploy-api.sh` already on the
server, which is the old one. It replaces the code, this script included, but does not make
the key, recreate Caddy or start MCP. A second deploy does all three: re-run the `deploy`
workflow for the same commit (Re-run all jobs on that run, or Run workflow on `main` if
nothing was pushed since), or push the next commit. When the server is already running the
commit it is sent, the script skips the backup and the release and still finishes these
steps. In the deploy log, look for `Created the MCP sign-in key`, `Recreated Caddy` and no
MCP warning, then check that `https://api.channelsync.movefwd.co/.well-known/oauth-authorization-server`
answers with JSON.

Manual fallback, on the server in `~/channelsync`, if a deploy cannot do it (for example
`openssl` is not installed):

1. Make the key as in "Make the first key" in
   [backend/docs/mcp-oauth-keys.md](backend/docs/mcp-oauth-keys.md), then restart the backend:

   ```bash
   sh scripts/production.sh up -d --no-build --wait --force-recreate backend
   ```

2. Recreate Caddy to load `/mcp` and the OAuth routes:

   ```bash
   sh scripts/production.sh up -d --no-deps --force-recreate caddy
   ```

3. Start the MCP server:

   ```bash
   sh scripts/production.sh --profile mcp up -d --build --wait mcp
   ```

With your own proxy instead of the `caddy` profile, MCP is not reachable from outside:
the `mcp` service publishes no port. Proxying `/mcp` to it means joining your proxy to
the Compose network or adding a loopback port mapping yourself.
