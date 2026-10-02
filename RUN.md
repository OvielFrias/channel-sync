# How to Run ChannelSync

## 1. Quick Start (One Command)

From the project root:

```bash
cd proto && make run
```

This starts both services automatically:
- **UI Dashboard**: http://localhost:5173
- **Backend API**: http://localhost:4000

---

## 2. Or Run in Two Separate Terminals

### Terminal 1 — Backend
```bash
cd proto/backend
npm run dev
```

### Terminal 2 — Frontend
```bash
cd proto/frontend
npm run dev
```

---

## 3. Seed Demo Data (Optional)

To load sample client stores and metrics, click the **"Seed Demo Data"** button in the sidebar footer, or run:

```bash
cd proto/backend
npm run seed:demo
```

---

## 4. Demo Logins

Open http://localhost:5173 in your browser:

- **Admin**: `admin@example.com` / `admin1234`
- **User**: `user@example.com` / `user1234`

*(Tip: You can also use the **Quick Presets** tab in the login modal to switch between them with one click.)*
