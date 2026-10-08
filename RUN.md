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
- **Shopify OAuth** (only if configured): http://localhost:4001

Source is bind-mounted for hot reload. The database is SQLite at `/data/dev.db` on the `sqlite-data` volume. On every backend start the container runs migrations and an idempotent demo seed automatically.

Demo accounts: see [Demo Logins](#6-demo-logins) below.

**Stop:** `Ctrl+C`, or `docker compose -f compose.dev.yml down`.

**Reset the database** (wipes the volume; next `up` re-migrates and re-seeds):

```bash
docker compose -f compose.dev.yml down -v
```

**Logs:**

```bash
docker compose -f compose.dev.yml logs -f backend
```

**One-off backend commands** (working directory inside the container is `/app`):

```bash
docker compose -f compose.dev.yml exec backend bun run prisma:generate
docker compose -f compose.dev.yml exec backend bun scripts/seed-demo.ts
```

The dev image has no Node; scripts that use `tsx` locally should be run as `bun scripts/<file>.ts` (e.g. `bun scripts/bootstrap-admin.ts`, `bun scripts/register-shopify-app.ts`).

**Env:** Compose loads `proto/backend/.env.example` (dev defaults), then `proto/backend/.env` if present (overrides). `DATABASE_URL`, `PORT`, and `SHOPIFY_OAUTH_PORT` are always set by Compose. A fresh clone needs no env setup. To customize (e.g. Shopify), copy and edit:

```bash
cp proto/backend/.env.example proto/backend/.env
```

The frontend gets `VITE_GRAPHQL_URL=http://localhost:4000/` from Compose.

**Caveats:**

- Docker and [Quick Start](#2-quick-start-one-command) both use ports 4000 and 5173 — stop one before starting the other.
- The Docker DB (volume) and the non-Docker DB (`proto/backend/prisma/dev.db`) are separate.
- The Shopify OAuth server starts only when `SHOPIFY_OAUTH_PUBLIC_URL` is set in `.env`.
- After changing `package.json` dependencies, rebuild: `docker compose -f compose.dev.yml up --build`.
- **Windows:** keep the repo inside the WSL filesystem (not `/mnt/c`) or file watching may not trigger hot reload. macOS Docker Desktop generally works.

---

## 2. Quick Start (One Command)

From the project root:

```bash
cd proto && make run
```

This runs the setup script first, then starts both services:
- **UI Dashboard**: http://localhost:5173
- **Backend API**: http://localhost:4000

The setup step is idempotent, so re-running it costs nothing.

---

## 3. Setup Only (First Run)

`make run` handles setup for you, but you can run it on its own:

```bash
cd proto && make setup
```

This writes `backend/.env` and `frontend/.env`, installs dependencies, generates
the Prisma client, applies migrations to `backend/prisma/dev.db`, and seeds the
demo environment. Existing values in those `.env` files are never overwritten,
so re-running is safe.

See `proto/RUN.md` for per-service setup and what each variable does.

---

## 4. Or Run in Two Separate Terminals

Run `cd proto && make setup` once first, then:

### Terminal 1 — Backend
```bash
cd proto/backend
bun run dev
```

### Terminal 2 — Frontend
```bash
cd proto/frontend
bun run dev
```

---

## 5. Seed Demo Data (Optional)

Setup already seeds the demo environment. To re-load it, click the **"Seed Demo Data"** button in the sidebar footer, or run:

```bash
cd proto/backend
bun run seed:demo
```

---

## 6. Demo Logins

Open http://localhost:5173 in your browser:

- **Admin**: `admin@example.com` / `admin1234`
- **User**: `user@example.com` / `user1234`

*(Tip: You can also use the **Quick Presets** tab in the login modal to switch between them with one click.)*

## 7. Production Docker (Single VPS)

Use Docker Engine/Desktop with Compose v2.24+. From the repository root:

```bash
cp .env.production.example .env.production
```

Provision JWT_SECRET (at least 32 random bytes) and CREDENTIAL_ENCRYPTION_KEY
(32 random bytes, base64 encoded) through your secret workflow, then populate
the local file. Do not commit it or copy development defaults into production.
On Linux, restrict its permissions with `chmod 600 .env.production`.
Keep the encryption key stable: replacing it makes stored Shopify credentials
unreadable. Keep both keys in your secret manager alongside database backups.
Set SHOPIFY_OAUTH_PUBLIC_URL to your public HTTPS origin if using Shopify; TLS
must be provided by your VPS reverse proxy. Leave it empty for local checks.

```bash
docker compose -f compose.prod.yml up -d --build
docker compose -f compose.prod.yml ps
```

The UI is served at http://localhost on port 80. Browser GraphQL requests go to
`/graphql`; `/shopify/*` is routed to the OAuth server. Backend ports stay internal.
The frontend waits for a healthy backend. Both services have healthchecks and
restart policies; health failures are visible in `ps` (Docker does not restart a
container merely because it is unhealthy).

The backend runs as the node user, initializes WAL, applies migrations, and starts
`node dist/src/index.js`. SQLite is `/data/channel-sync.db` on the separate
`production-data` named volume. It is not the development SQLite volume.
The production Compose project has its own name, so it does not replace the
development containers when both Compose files are used from the same checkout.
There is no automatic demo seed; production rejects demo seeding through both
GraphQL and operator code. The production UI hides demo presets and seed controls.

Register your intended account through Sign Up, then promote that exact account:

```bash
docker compose -f compose.prod.yml exec backend node dist/scripts/bootstrap-admin.js <user-id> <exact-email>
```

Shopify operator registration uses `dist/scripts/register-shopify-app.js`; provide
the app secret through your established secret workflow. After #17 lands,
platform ADMIN does not grant organization access; provision organization
membership through #21's API or trusted operator tooling.

### Verify persistence and WAL

Create an account or personal dataset, then restart without deleting the volume:

```bash
docker compose -f compose.prod.yml down
docker compose -f compose.prod.yml up -d
docker compose -f compose.prod.yml exec backend node --input-type=module -e 'import {createClient} from "@libsql/client"; const db=createClient({url:process.env.DATABASE_URL}); console.log((await db.execute("PRAGMA journal_mode")).rows[0].journal_mode); db.close();'
```

Confirm the account/dataset still exists and the command prints `wal`.
Keep `down` free of `-v`; that option deletes the database volume.

### Backup and restore

Take a consistent live SQLite snapshot, including committed WAL data, then copy it
off the volume. Use a new filename for each backup; existing backups are not replaced.

```bash
docker compose -f compose.prod.yml exec backend node scripts/production-backup.mjs /data/backups/channel-sync-YYYYMMDD.db
docker compose -f compose.prod.yml cp backend:/data/backups/channel-sync-YYYYMMDD.db ./channel-sync-YYYYMMDD.db
```

Protect the copied database and encryption keys. Do not copy only the live `.db`
file while the application is writing. See [SQLite's backup guidance](https://sqlite.org/backup.html).
To restore, stop the stack and restore the snapshot as `/data/channel-sync.db` into
a new/replacement production volume owned by UID/GID 1000. Keep the associated
encryption key. Leave old WAL/SHM files behind, retain the original volume until
the restored data is verified, then start the stack to apply any newer migrations.

Image build contexts exclude environment files, local databases and build output.
The runtime retains Prisma CLI dependencies for startup migrations and uses the
compiled operator commands. Rebuild images for application or base-image updates.
Existing dependency advisories require separate follow-up; this change preserves
the lockfiles. The frontend's source-map-js advisory is in build tooling rather
than the static nginx runtime; the Prisma/config/deepmerge-ts advisory remains
relevant to the retained migration tooling.
