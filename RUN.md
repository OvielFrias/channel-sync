# How to Run ChannelSync

## 1. Quick Start (One Command)

From the project root:

```bash
cd proto && make run
```

This runs the setup script first, then starts both services:
- **UI Dashboard**: http://localhost:5173
- **Backend API**: http://localhost:4000

The setup step is idempotent, so re-running it costs nothing.

---

## 2. Setup Only (First Run)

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

## 3. Or Run in Two Separate Terminals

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

## 4. Seed Demo Data (Optional)

Setup already seeds the demo environment. To re-load it, click the **"Seed Demo Data"** button in the sidebar footer, or run:

```bash
cd proto/backend
bun run seed:demo
```

---

## 5. Demo Logins

Open http://localhost:5173 in your browser:

- **Admin**: `admin@example.com` / `admin1234`
- **User**: `user@example.com` / `user1234`

*(Tip: You can also use the **Quick Presets** tab in the login modal to switch between them with one click.)*
