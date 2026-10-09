# How to Run ChannelSync

For Docker-based dev (recommended), see [Docker Dev](../RUN.md#1-docker-dev-recommended) in the root `RUN.md`.

---

## 1. Quick Start (One Command)

From the `proto` folder:

```bash
make run
```

This runs the setup script first, then starts both services:
- **UI Dashboard**: http://localhost:5173
- **Backend API**: http://localhost:4000

The setup step is idempotent, so re-running it costs nothing.

---

## 2. Setup Only (First Run)

`make run` handles setup for you, but you can run it on its own:

```bash
make setup
```

This writes `backend/.env` and `frontend/.env`, installs dependencies, generates
the Prisma client, applies migrations to `backend/prisma/dev.db`, and seeds the
demo environment.

Per-service variants exist if you only need one side:

```bash
cd proto/backend  && make setup   # backend only
cd proto/frontend && make setup   # frontend only
```

Generated files:

| File | Purpose |
|---|---|
| `backend/.env` | `DATABASE_URL` plus generated `JWT_SECRET` and `CREDENTIAL_ENCRYPTION_KEY` |
| `frontend/.env` | `VITE_GRAPHQL_URL`, derived from `PORT` in `backend/.env` |

Existing values are never overwritten, so you can edit either file by hand and
re-run setup safely. See `backend/.env.example` for what each variable does.

---

## 3. Or Run Separately in Two Terminals

Run `make setup` once first so the database is migrated:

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

## 4. Seed Demo Data (Optional)

Setup already seeds the demo environment. To re-load it, click the **"Seed Demo Data"** button in the sidebar footer, or run:

```bash
cd proto/backend
ALLOW_DEMO_SEED=true bun run seed:demo
```

---

## 5. Demo Logins

Existing development setups should rerun `make setup` from `proto` to backfill
the explicit demo-seed opt-in. Production always blocks demo seeding.

Open http://localhost:5173 in your browser:

- **Admin**: `admin@example.com` / `admin1234`
- **User**: `user@example.com` / `user1234`

*(Tip: You can also use the **Quick Presets** tab in the login modal to switch between them with one click.)*
