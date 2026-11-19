# ChannelSync

**ChannelSync: Unified Marketing Analytics and Multi-Client Intelligence Platform**

ChannelSync connects each client's Shopify store, Meta Ads account, and Klaviyo or Omnisend email platform into one agency dashboard. It ranks which clients need attention, tracks stock and Business Health (stock runway and break-even ROAS), alerts on low stock and margin problems, tags email campaigns for insights, and can be used from Claude through an MCP connector. It runs as a hosted, invitation-only, multi-organization web app.

```
 ██████╗ ██╗  ██╗ █████╗ ███╗   ██╗███╗   ██╗███████╗██╗     ███████╗██╗   ██╗███╗   ██╗ ██████╗
██╔════╝ ██║  ██║██╔══██╗████╗  ██║████╗  ██║██╔════╝██║     ██╔════╝╚██╗ ██╔╝████╗  ██║██╔════╝
██║      ███████║███████║██╔██╗ ██║██╔██╗ ██║█████╗  ██║     ███████╗ ╚████╔╝ ██╔██╗ ██║██║
██║      ██╔══██║██╔══██║██║╚██╗██║██║╚██╗██║██╔══╝  ██║     ╚════██║  ╚██╔╝  ██║╚██╗██║██║
╚██████╗ ██║  ██║██║  ██║██║ ╚████║██║ ╚████║███████╗███████╗███████║   ██║   ██║ ╚████║╚██████╗
 ╚═════╝ ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═══╝╚═╝  ╚═══╝╚══════╝╚══════╝╚══════╝   ╚═╝   ╚═╝  ╚═══╝ ╚═════╝
                unified marketing analytics · multi-client intelligence platform
```

## Why this project exists

E-commerce agencies run every one of their clients across Shopify, Meta
Ads, Meta Business Suite, Google Ads, and Klaviyo/Omnisend — each platform
has its own dashboard and its own definition of the same metric. There's no
single place that answers the question an account manager actually asks in
the morning: **which of my client accounts needs attention right now?**

Existing tools each solve one slice (Triple Whale for attribution, Looker
Studio for reporting, AdManage.ai for controls) but none combine:

- standardized cross-platform data behind one schema,
- a multi-client agency view instead of single-brand dashboards,
- user-configurable alert rules (ROAS drops, CPA spikes, stock-outs).

## What we're building

One dashboard that pulls each client's storefront and ad data into
normalized metrics, evaluates it against rules the user controls, and
surfaces only the accounts that need attention. Built as a five-person
university capstone: 8 weeks, 4 two-week sprints, agile — covering
frontend & dashboard design, backend, database design & standardization
(+ security/auth), external API integrations, and data analysis / AI
features as the stretch goal.

## Quick Start

### Backend session API

`login` and `signup` return a short-lived access JWT and an opaque refresh token.
`refresh(refreshToken: String!)` consumes that refresh token and returns a new
pair atomically within the same login session. Invalid, expired, rotated, or revoked tokens all return
`UNAUTHENTICATED` with the message `Invalid refresh token`.

`logout(refreshToken: String): Boolean!` revokes the whole login session,
including tokens rotated from the presented token. It does not require a valid
access JWT; possession of any retained refresh token from that session authorizes
revocation. Missing, unknown, and already-revoked tokens return `true`, so callers
can always clear local session state. Other logins by the same user and other
users remain active. Existing access JWTs remain valid until their normal expiry
(`JWT_ACCESS_TTL`, default 15 minutes).

Reusing a rotated token within 60 seconds fails without revoking the session,
allowing concurrent tabs to keep the winning refresh response. Reuse more than
60 seconds after rotation revokes the session. Rotated token hashes are retained
for logout/replay detection until their expiration; successful rotation prunes
expired rows in that session. Logout using a pruned token cannot identify its
former session. Inactive expired sessions are not globally swept by this change.
This targets the current single-process backend; multi-process SQLite contention
can still return a transient database error.

### Account access policy

Production account creation is invitation-only after the initial operator account
has been created. Organization owners and admins create single-use invitations;
invitees use `/invite` to create an account or join an existing one. A deployment
may explicitly opt into public signup with `ALLOW_PUBLIC_SIGNUP=true`, but this is
not the default and should only be used when the operator accepts the additional
account-provisioning risk.

Password recovery is not part of the current MVP. Users who cannot sign in must
contact their organization administrator. Demo accounts and demo credentials are
development-only: production startup and demo seeding do not create or enable
them.

Migration `20261015000000_refresh_sessions` gives each existing token its own
session ID and preserves existing logins. Apply migrations before running this
backend version. Downgrading requires restoring the pre-upgrade database backup.

The frontend (#47) coordinates in-flight refreshes across tabs, reads the latest
token from shared `localStorage` before each refresh, sends the newest token on
logout, and discards late refresh responses after logout. A tab refreshing a stale
in-memory token more than 60 seconds after rotation would revoke every tab's session,
so keep that coordination in place when changing session code.

### 1. Run both Backend and Frontend

From the project root:

```bash
make run
```

Or run each service individually:

- **Backend** (port 4000):
  ```bash
  cd backend && npm run dev
  ```
- **Frontend** (port 5173):
  ```bash
  cd frontend && npm run dev
  ```

Open [http://localhost:5173](http://localhost:5173) in your browser.

### 2. Seed Demo Data (Optional / 1-Click)

To populate sample clients (*Move Fwd Brand A*, *Urban Apparel Co*, *Keto Snacks Direct*), connected Shopify/Meta integrations, and realistic historical metrics:

- Click **"Seed Demo Data"** in the UI sidebar footer, OR
- Run via terminal:
  ```bash
  cd backend && npm run seed:demo
  ```

### 3. Demo Credentials

- **Admin Account**: `admin@example.com` / `admin1234` (Full access to all clients, integrations, and sync actions)
- **Restricted User**: `user@example.com` / `user1234` (Scoped read access to assigned client memberships)
- Use the **Quick Presets** in the login modal to switch between identities with one click.

---

## Self-hosting

Run your own copy on a VPS with automatic HTTPS, using your own Meta app:
see [SELF_HOSTING.md](SELF_HOSTING.md).

## Using ChannelSync from Claude

ChannelSync has an MCP connector, so Claude can read your clients' performance, stock and email data and
help tag emails. Server setup is in [RUN.md](RUN.md#mcp-server-for-claude).

**Connect**
- Claude.ai and Claude Desktop: Settings, Connectors, Add custom connector. Paste the URL from ChannelSync under
  Settings > Connected apps (it ends in `/mcp`).
- Claude Code: `claude mcp add --transport http channelsync <url>`, then run `/mcp` in Claude Code to sign in.

**Sign in and consent.** Claude opens a ChannelSync page. Sign in, check the app name and where it returns to
(the name is whatever the app reports, so it is not verified), and approve. Approve in the browser Claude
opened: a consent link opened anywhere else cannot finish the sign-in. Claude then acts as you and sees
only the clients you can see.

**Revoke.** Settings > Connected apps > Revoke. Access ends right away. To use Claude again, connect again.

**What Claude can do**
- Read clients, performance, stock alerts and live Shopify inventory, email lists, email text and email insights.
- Tag emails with a format, an intent and products, up to 50 per request. Tags are saved as suggestions
  unless you ask for approval in the chat.
- Use two ready-made prompts: `review_emails` (tag a client's untagged emails) and `email_test_ideas`
  (a ranked list of tests with evidence and sample sizes). Pick them from the prompt or attachment menu.

**What Claude cannot do.** Change anything else: no other writes, no settings, no connecting or disconnecting
integrations. It cannot read Meta or Shopify data beyond what ChannelSync stores plus live inventory; use
those platforms' own connectors for their figures. It treats email text and names as data, not instructions.

**Who may suggest or approve.** Anyone who can see the client, analysts included, can have Claude suggest tags.
Only the client's owners and admins can have Claude approve them. A suggestion counts in Email insights only
after a person approves it in the app's tag editor.

## Features & UI Testing Capabilities

The app's main screens, plus developer screens for checking connectors and models:

1. **Multi-Client Overview (`/`)**
   - Investigation queue: one entry per client with breached values and thresholds, spend exposure, latest data age, data cautions, and a deterministic next check. Performance severity comes first, followed by data-only checks; each severity groups by currency and ranks by spend within that currency (unknown/mixed currencies last, then name/ID ties). Spend is exposure, not estimated loss.
   - Investigation links retain the selected 7/30/90-day range and focus in the URL. The client overview highlights the triggering MER or CPA metric, repeats the evidence and next check, and links back to the same portfolio range. Old links explain when the selected rule no longer breaches current data or thresholds.
   - KPI strip: Aggregate Ad Spend, Blended Store Revenue, Blended ROAS, Clients Requiring Attention.
   - Client Portfolio Health grid: Live status pills (`STABLE`, `ACTION NEEDED`, `STOCK WARNING`).
   - Cross-Platform Performance Overlay: Interactive Recharts chart comparing Meta ad spend against Shopify revenue.
   - Alerts & Anomaly Feed: Rule-driven alerts flagging ROAS drops and CPA spikes. Persisted low-stock, stock-runway, and break-even ROAS alerts appear in the notification bell.
   - Dynamic Threshold Sliders: Live re-evaluation of client health when modifying ROAS Drop %, CPA Ceiling, or Stock Warning days.

2. **Client Accounts (`clients`)**
   - Manage multi-client boundaries and reporting timezones.
   - Inspect connected Shopify stores and Meta Ads accounts per client.
   - Enable / disable integration toggles.
   - Add new client accounts or platform connections (Admin only).
   - **Email tab:** Klaviyo or Omnisend revenue and orders, email previews, product and style tagging, and Insights grouped by tag.
   - **Business Health tab:** stock runway per variant against reorder lead time, break-even ROAS next to actual Meta ROAS, and cost coverage.
   - **Expenses & product settings:** per-order, percentage, and monthly expenses, fallback unit costs, and lead times.

3. **Cross-Platform Trends (`trends`)**
   - Deep-dive multi-metric overlay timeline (Shopify Revenue, Meta Ad Spend, Conversion Value, ROAS, CPA, Clicks).
   - Scope by individual brand or blended portfolio total.
   - Granular daily observation table.

4. **Meta Ads Stub Tester (`meta-ads`)**
   - Live query tester for `query metaAdsInsights`.
   - Inspect daily synthetic records (Spend, Impressions, Clicks, Conversions, ROAS, CPA, `isMock`).
   - "Sync to Metrics Table" button to import observations into SQLite via `metaDailyBatch`.
   - Collapsible raw GraphQL JSON inspector.

5. **Shopify Connector Hub (`shopify`)**
   - Live order reader querying `query shopifyOrders`.
   - Run `mutation syncShopifyOrders` with custom day ranges (7–60 days).
   - Live feedback on orders processed and metrics imported.
   - Shopify custom app OAuth setup and installation guide.

6. **Raw Normalized Metrics Explorer (`metrics-explorer`)**
   - Direct query tester for `query metrics(...)`.
   - Filter by Client, Integration, Metric Key, Granularity (`day` / `event`), Attribution Key, Currency, Date Range, and `isMock`.
   - Verifies exact BigInt `valueScaled` storage and precision scaling.

7. **Threshold Rules & Anomaly Engine (`rules`)**
   - Interactive sensitivity controls.
   - Real-time client evaluation matrix showing exact rule breaches.

8. **Mathematical Analysis Lab (`math-lab`)**
   - Linear Regression: Meta spend vs Shopify revenue with slope, intercept, and R² fit.
   - Descriptive Statistics: Mean, median, standard deviation, variance, min, max.
   - Markov Chains: Transition matrix and next state prediction.
   - Saved datasets and past analysis job inspector.

9. **Access Control & Roles (`access`)**
   - Test multi-tenant authorization boundaries between `ADMIN` and `USER`.
   - Assign / revoke client memberships via `mutation setClientMembership`.

10. **Client Notes**
   - Record promos, site tests, and other client context with optional date ranges, URLs, status, and results.
   - Query notes by client and chart window; notes overlap a window when they start before its end and have not ended before its start.
   - Create, update, and delete notes through the GraphQL API, subject to the same client membership scope as metrics.

The Wizard-of-Oz validation task is intentionally external to the application: collect reactions from one or two staff or survey participants, then file any findings as separate GitHub issues rather than changing behavior silently.

---

## Validation & Testing

- **Backend Unit Tests**:
  ```bash
  cd backend && npm test
  ```
- **Typecheck & Build**:
  ```bash
  cd backend && npm run typecheck && npm run build
  cd frontend && npm run build
  ```
- **Linting**:
  ```bash
  cd frontend && npm run lint
  ```
