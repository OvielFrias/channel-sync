# Self-hosting ChannelSync

This guide gets your own copy of ChannelSync running on a server you control, with automatic HTTPS and your own Meta app. You do not need to know Docker. Expect about 30 minutes, most of it waiting for DNS and Meta.

## What you need

- A Linux server (a VPS) with at least **2 GB of RAM**, a public IP address and ports 80 and 443 open. Ubuntu LTS works well.
- **Docker** with the Compose plugin installed on that server (`docker compose version` should print v2.24 or newer).
- A domain name you can add DNS records to.
- A Facebook account that can create a Meta app.

Get the code on the server and work from its folder:

```bash
git clone https://github.com/tonesdev/channel-sync.git
cd channel-sync
```

## Choose a mode

| Mode | What it is | Pick it when |
|---|---|---|
| `single` | One domain serves the web app and the API. | You want the simplest setup. |
| `api` | The server runs only the API. The web app is hosted elsewhere, for example on Vercel. | You want the web app on Vercel. |

## Point DNS at the server

Create these records with your DNS provider, using your server's public IPv4 address. Wait until they resolve (`dig +short app.example.com`) before running the installer; Caddy needs DNS to get a certificate.

**Single mode**, one record:

| Type | Name | Value |
|---|---|---|
| A | `app.example.com` | your server IP |

**API mode**, one record for the API. The web app's own record comes from Vercel (see [the Vercel variant](#variant-frontend-on-vercel)):

| Type | Name | Value |
|---|---|---|
| A | `api.example.com` | your server IP |
| CNAME | `app.example.com` | the target Vercel shows you |

## Run the installer

Single mode:

```bash
sh scripts/install.sh --domain app.example.com --mode single
```

API mode (`--domain` is the API domain, `--frontend-origin` is where the web app lives):

```bash
sh scripts/install.sh --domain api.example.com --mode api --frontend-origin https://app.example.com
```

Run it without flags to be asked for each value. The installer:

1. Generates a `JWT_SECRET` and a `CREDENTIAL_ENCRYPTION_KEY` with `openssl`. It never prints them.
2. Writes `.env.production` (mode 600) and a small `.env` that tells Compose which domain and mode to use.
3. Pulls the published images (or builds them if they cannot be pulled) and starts the stack through `scripts/production.sh`.

It refuses to overwrite an existing `.env.production`. Pass `--force` to change the domain or mode later. `--force` keeps your existing secrets, because changing `CREDENTIAL_ENCRYPTION_KEY` makes stored credentials unreadable. Pass `--no-start` to write the files without starting anything.

**Back up `.env.production`** together with your database backups. Without the encryption key a restored database cannot decrypt its stored credentials.

### Password reset email

Password recovery is sent by the backend over SMTP with implicit TLS (port 465 by default). Add `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM` to `.env.production` using credentials from your SMTP provider. The sender address must be verified with that provider. `FRONTEND_ORIGIN` must point to the HTTPS app origin so reset links return to the right site. Keep SMTP credentials only in the server's environment file.

Local development works without SMTP credentials: request a reset and copy the one-time link from the backend log. The link expires after 30 minutes.

Check that it is up: open `https://app.example.com` (single mode) or `https://api.example.com/healthz` (API mode). The first certificate can take a minute.

To pin a release instead of `latest`, add `CHANNELSYNC_VERSION=1.2.3` to `.env` (the version of a `v1.2.3` tag).

## Make yourself admin

1. Open the web app and sign up with the email you want as admin.
2. Look up your user id (type your exact signup email when asked):

   ```bash
   sh scripts/production.sh exec backend node --input-type=module -e 'import readline from "node:readline/promises"; import {prisma} from "./dist/src/prisma.js"; const input=readline.createInterface({input:process.stdin,output:process.stdout}); const email=await input.question("Exact signup email: "); input.close(); console.log(await prisma.user.findUnique({where:{email},select:{id:true,email:true}})); await prisma.$disconnect();'
   ```

3. Promote the account:

   ```bash
   sh scripts/production.sh exec backend node dist/scripts/bootstrap-admin.js <user-id> <exact-email>
   ```

Sign out and back in. Admins see the Settings page.

## Create a Meta app

ChannelSync reads ad data through your own Meta app, so Meta bills and rate-limits you separately from anyone else.

1. Go to [developers.facebook.com/apps](https://developers.facebook.com/apps) and choose **Create app**.
2. Pick the **Business** app type and finish the wizard.
3. In the app dashboard, add the product **Facebook Login for Business**.
4. Open its settings and add this to **Valid OAuth Redirect URIs** (use your API domain in API mode):

   ```
   https://app.example.com/meta/callback
   ```

   The installer prints this exact value. It is `${API_PUBLIC_URL}/meta/callback`.
5. Under **App review**, request the permissions `ads_read` and `business_management`. While the app is in development mode, people with a role on the app can already connect.
6. Under **App settings > Basic**, copy the **App ID** and **App Secret**.

## Enter the app ID and secret

In ChannelSync, open **Settings**, find Meta, paste the App ID and App Secret, and save. The secret is stored encrypted and is never shown again. Then choose **Connect with Facebook** and approve the dialog.

## Connect a Shopify store

Each client store gets its own app in the Shopify Dev Dashboard with custom distribution. An owner or admin of the client's organization does this in the web app, with no shell access:

1. Open **Clients**, pick the client, and choose **+ Add Integration > Shopify Store > Start guided setup**.
2. Follow the five steps. The guide shows the exact values to paste into the Dev Dashboard, with copy buttons: App URL `${API_PUBLIC_URL}/shopify/install`, Redirect URL `${API_PUBLIC_URL}/shopify/callback`, and the scopes.
3. Paste the app's Client ID and Client secret when asked. The secret is stored encrypted with `CREDENTIAL_ENCRYPTION_KEY` and is never shown again.
4. Choose Custom distribution for the store, generate the install link, and open it (or send it to the store owner). After the install, Shopify returns the browser to the web app and the client card shows **Connected**.

`API_PUBLIC_URL` and `FRONTEND_ORIGIN` must both be set; the installer sets them. The operator CLI (`npm run shopify:register`) still works. Details are in [backend/docs/shopify-connector.md](backend/docs/shopify-connector.md).

## Before going live

Do these once the stack is running, before real stores and store owners use it.

- [ ] **Take a backup** (see [Backups and upgrades](#backups-and-upgrades)).
- [ ] **Link older refund amounts to their orders.** Run this once, after deploying a release that includes it:

  ```bash
  sh scripts/production.sh exec backend node dist/scripts/backfill-refund-links.js
  ```

  It prints, for each store, how many refunds it linked and how many are still unlinked. It only matters for stores that synced refunds before migration `20261120000800`; on a fresh install it links nothing. It is safe to run again.
- [ ] **Set up password reset email** ([Password reset email](#password-reset-email)). Until it is set up, the forgot-password form shows "Password reset email is not configured on this server" and nobody can request a new reset link.
- [ ] **Turn on Shopify's privacy webhooks for each store's app.** In the Shopify Dev Dashboard, point the compliance webhooks (`customers/data_request`, `customers/redact`, `shop/redact`) at the **Webhook URL** shown in ChannelSync's Shopify setup. ChannelSync records and handles these requests only when they arrive, and Shopify requires them for apps distributed through the App Store.
- [ ] **Set a security contact.** Replace the contact line in [.github/SECURITY.md](.github/SECURITY.md) with an address you monitor, and publish the same address at `/.well-known/security.txt` on your site.
- [ ] **Test the privacy flow on a Shopify development store** with [docs/shopify-privacy-live-test.md](docs/shopify-privacy-live-test.md).

## Variant: frontend on Vercel

Use this with `--mode api`. The API server never serves the web app; Vercel does.

1. In Vercel, import the repository and set the **Root Directory** to `frontend`.
2. Add this environment variable for the build:

   ```
   VITE_GRAPHQL_URL=https://api.example.com/graphql
   ```

   It must point at the API domain. The web app calls the API directly, so long syncs are not cut short by Vercel's proxy timeouts.
3. Add your custom domain (`app.example.com`) to the Vercel project and create the DNS record Vercel shows you.
4. Deploy. `frontend/vercel.json` makes paths like `/settings` load the app.

`--frontend-origin` must match the Vercel domain exactly, with no trailing slash. The API only accepts browser requests from that origin.

In API mode the `frontend` container is unused. Start and upgrade with `backend caddy`, for example `sh scripts/production.sh up -d --wait backend caddy`.

## Backups and upgrades

All production commands go through `scripts/production.sh`. It picks the right data volume and refuses `down -v`.

```bash
# Backup
BACKUP_NAME="channel-sync-$(date -u +%Y%m%dT%H%M%SZ)"
sh scripts/production.sh exec backend node scripts/production-backup.mjs "/data/backups/$BACKUP_NAME.db"
sh scripts/production.sh cp "backend:/data/backups/$BACKUP_NAME.db" "./$BACKUP_NAME.db"

# Restore a snapshot into a new volume
sh scripts/production.sh restore ./channel-sync-20260101T000000Z.db

# Upgrade: fetch the new code and images, then restart
git pull
sh scripts/production.sh pull
sh scripts/production.sh up -d --wait
```

Copy backups off the server. Take a backup before every upgrade. The maintenance-window upgrade, rollback and recovery procedures are in [RUN.md section 7](RUN.md#7-production-docker-single-vps).

## Already run your own proxy?

Remove `COMPOSE_PROFILES=caddy` from `.env` so Caddy is not started. The frontend then listens only on `127.0.0.1:${CHANNELSYNC_HTTP_PORT}`; point your proxy there and give `/graphql` read and send timeouts of at least 900 seconds. The backend ports are not published, so `/shopify/*` and `/meta/*` must also reach the backend through the frontend container's nginx. Your proxy must set `X-Forwarded-For` to the address it saw (most do by default): nginx passes that address on, and the sign-in rate limits are kept per address. The MCP server for Claude publishes no port and nginx does not route Claude's sign-in paths (`/oauth/*`), so connecting Claude is not supported with your own proxy as shipped; see the "MCP server for Claude" section in [RUN.md](RUN.md).

## Troubleshooting

- **Certificate errors:** the domain does not resolve to this server yet, or ports 80/443 are blocked. Check with `sh scripts/production.sh logs caddy`.
- **Port 80 already in use:** another web server is running on the host. Stop it or use your own proxy as above.
- **Shopify says the redirect URI is not allowed:** the app's released version must list `${API_PUBLIC_URL}/shopify/callback` under Redirect URLs. Changing it needs a new version and a Release.
- **Meta says the redirect URI is invalid:** it must match `${API_PUBLIC_URL}/meta/callback` exactly, including `https://`.
