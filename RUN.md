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
