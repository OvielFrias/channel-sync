# ChannelSync

**One dashboard for every client an e-commerce agency manages.** ChannelSync pulls each client's Shopify sales, Meta ad spend and Klaviyo or Omnisend email results into one place. It then tells account managers which clients need attention today and what to check first.

![The Overview ranks clients by urgency. Clicking Investigate opens the client with the rule that fired and the next check to run.](docs/media/triage.gif)

**[Read the ChannelSync Build Story →](https://channelsyncbuildstory.netlify.app/)** Sprint by sprint: what we shipped, the decisions behind it, what broke, and the work that didn't make it.

*CS Senior Project, Fall 2026. Five students, eleven weeks, 116 merged pull requests.*

## The problem

An agency account manager might handle 16 clients and log into six tools to answer one question: *is this client okay?* Shopify knows sales, Meta knows ad spend, and Klaviyo knows email. None of them connect the three, and none are built for an agency with many clients. We interviewed our sponsor agency and surveyed account managers, and the same request kept coming up: one screen, across clients, that flags problems.

## Features

| What it does | What it looks like |
|---|---|
| **Investigation queue.** The Overview ranks every client by urgency using rules your team sets (MER floor, CPA ceiling, sudden drops, low stock). Each flagged client comes with the number that broke the rule and a suggested next check. | *Shown at the top of this page.* |
| **Client deep dive.** One page per client with tabs for Inventory, Ads, Email, Business Health and Notes, all on one date range. Promotions and site tests show up on the charts, so a spike has context. | ![Client tabs](docs/media/client-tabs.gif) |
| **Trends.** Shopify revenue against Meta spend for one client or the whole portfolio, with blended ROAS (MER) on a second axis. | ![Trends](docs/media/trends.gif) |
| **Business Health.** A CFO view per client: stock runway against reorder lead time, profit per order, max affordable CAC and break-even ROAS. | ![Business Health](docs/media/business-health.jpg) |
| **Alerts you control.** Each team sets its own thresholds. A notification center links straight to the client that needs attention. | ![Rules and notifications](docs/media/alerts.gif) |
| **Ask Claude about your clients.** A built-in MCP server lets Claude read performance, inventory and email data with OAuth sign-in and scoped access. Claude can also suggest email tags for a person to approve. | |

Also included: agencies as organizations with Owner, Admin and Analyst roles and invite links; a presentation mode that swaps in sample data for demos; and a mobile layout.

## How it's built

```mermaid
flowchart LR
  UI["React + TypeScript<br/>Vite, shadcn/ui, Recharts"] -->|GraphQL| API["Apollo GraphQL API<br/>Node, Prisma"]
  Claude["Claude<br/>(MCP connector)"] -->|OAuth + MCP| MCP["Apollo MCP Server"] --> API
  API --> DB[("SQLite (WAL)")]
  API --> Shopify & Meta["Meta Ads"] & Email["Klaviyo / Omnisend"]
```

The app runs in Docker on a single AWS Lightsail server behind Caddy. Every push to `main` deploys automatically, with a database backup first. Tests: 1,042 cases across unit, HTTP integration, property-based (fast-check), GraphQL fuzzing, Playwright end-to-end and performance budgets, run by 7 GitHub Actions workflows.

## Team

| | Role | Main contributions | PRs |
|---|---|---|---|
| **Antonio Luna** ([@tonesdev](https://github.com/tonesdev)) | Backend, UI | UI redesign, investigation queue, low-stock alerts, Business Health, end-to-end, performance and property tests | 47 |
| **Jacob Estep** ([@Jakestep](https://github.com/Jakestep)) | API integrations | Shopify, Meta, Klaviyo and Omnisend connectors, auto-deploy pipeline, team invites, Claude MCP server | 45 |
| **Oviel Frias** ([@OvielFrias](https://github.com/OvielFrias)) | Database, security | Client-scoped data model, organizations and roles, production Docker and backups, login sessions, Shopify privacy compliance | 13 |
| **Sebastian Rodriguez** ([@sebbas15](https://github.com/sebbas15)) | Frontend | Wrote the auth, notification and onboarding epics (19 issues); notification center, client notes, onboarding tour | 6 |
| **Jameson Jolley** ([@jameson-m-jolley](https://github.com/jameson-m-jolley)) | Data and AI | Stack research and the first prototype the codebase grew from, Math Lab, Apollo MCP server, sync scheduler, SPML demand-forecasting models | 5 |

PR counts aren't the whole story. Planning, research, reviews and work that was later cut aren't counted. The [build story](https://channelsyncbuildstory.netlify.app/) covers those, including Jameson's Rust embeddings service and his [SPML forecasting models](https://github.com/jameson-m-jolley/spml), which he set aside because the predictions weren't reliable enough.

## Timeline

```mermaid
gantt
  title ChannelSync, Sept 14 to Dec 3, 2026
  dateFormat YYYY-MM-DD
  axisFormat %b %d
  todayMarker off
  section Sprints
  Planning and prototypes            :s0, 2026-09-14, 2026-09-28
  Sprint 1 · Foundations             :s1, 2026-09-28, 2026-10-12
  Sprint 2 · Go live and redesign    :s2, 2026-10-12, 2026-10-26
  Sprint 3 · Email and alerts        :s3, 2026-10-26, 2026-11-09
  Sprint 4 · Claude, Business Health :s4, 2026-11-09, 2026-11-23
  Hardening and submission           :s5, 2026-11-23, 2026-12-04
  section Antonio
  Prototype UI, dev Docker           :2026-09-30, 2026-10-10
  Redesign, login shell              :2026-10-14, 2026-10-24
  Stock alerts, investigation queue  :2026-10-28, 2026-11-10
  Business Health                    :2026-11-15, 2026-11-30
  E2E, perf, property tests          :2026-11-28, 2026-12-03
  section Jake
  Shopify and Meta connectors        :2026-09-28, 2026-10-10
  Hosting and auto-deploy            :2026-10-14, 2026-10-22
  Invites, Klaviyo, Omnisend         :2026-10-20, 2026-11-07
  Claude MCP server                  :2026-11-10, 2026-11-20
  Client page and email UI           :2026-11-18, 2026-11-21
  section Oviel
  Data model, access control         :2026-09-28, 2026-10-03
  Organizations, production Docker   :2026-10-03, 2026-10-10
  Login sessions                     :2026-10-13, 2026-10-17
  Security reviews                   :2026-10-29, 2026-11-17
  Shopify privacy hardening          :2026-11-18, 2026-11-29
  Security policy, go-live checklist :2026-12-01, 2026-12-03
  section Sebastian
  Client notes, dashboard fixes      :2026-10-01, 2026-10-08
  Auth, alert, onboarding epics      :2026-10-14, 2026-10-16
  Notification center, tour          :2026-10-15, 2026-11-20
  section Jameson
  Stack research, first prototype    :2026-09-14, 2026-09-21
  Rust embeddings service            :2026-10-02, 2026-10-06
  Apollo MCP server                  :2026-10-05, 2026-10-09
  Nightly sync scheduler             :2026-10-12, 2026-10-16
  SPML forecasting models            :2026-11-06, 2026-11-14
```

## Try it

The hosted app at [channelsync.movefwd.co](https://channelsync.movefwd.co) is invite-only. To run it yourself with sample data, install [Docker](https://www.docker.com/products/docker-desktop/) and run:

```bash
docker compose -f compose.dev.yml up --build
```

Open [localhost:5173](http://localhost:5173) and sign in as `admin@example.com` / `admin1234`, or as the account manager `user@example.com` / `user1234`, who sees only assigned clients. These accounts exist only in the local development database.

More: [run guide](RUN.md) · [self-hosting](SELF_HOSTING.md) · [Business Health formulas](docs/business-health-formulas.md) · connector guides for [Shopify](backend/docs/shopify-connector.md), [Meta Ads](backend/docs/meta-connector.md) and [email](backend/docs/email-connector.md) · [security policy](.github/SECURITY.md)

<details>
<summary>Running without Docker</summary>

Install Bun, Make and OpenSSL, then run `make run` from the repository root. It installs dependencies, applies the SQLite migrations, seeds the demo workspace, and starts the [dashboard](http://localhost:5173) and [GraphQL API](http://localhost:4000/). To reload the sample data, sign in as the admin and select **Seed demo data** in the sidebar.

Checks (after `make setup`; needs Node.js and npm):

```bash
(cd backend && npm test && npm run typecheck && npm run build)
(cd frontend && npm test && npm run lint && npm run build)
```

</details>

<details>
<summary>Self-hosting and going live</summary>

Deploy with Docker Compose and automatic HTTPS, either on one domain or with the frontend and API hosted separately. See the [self-hosting guide](SELF_HOSTING.md). Before real stores use it, work through the [before going live checklist](SELF_HOSTING.md#before-going-live): a one-time refund backfill, password reset email, Shopify privacy webhooks and a security contact.

After the first operator account is created, production signup is invitation-only. Operators can turn on public signup with `ALLOW_PUBLIC_SIGNUP=true`. Password reset email needs SMTP settings ([details](SELF_HOSTING.md#password-reset-email)). For local development, request a reset from the login page and copy the one-time URL from the backend log.

</details>

<details>
<summary>Connecting Claude</summary>

1. In ChannelSync, open **Settings → Connected apps** and copy the connector URL.
2. In Claude.ai or Claude Desktop, open **Settings → Connectors → Add custom connector** and paste the URL. In Claude Code, run `claude mcp add --transport http channelsync <url>`, then use `/mcp` to sign in.
3. Sign in to ChannelSync in the browser Claude opens. Check the app's reported name and return address before approving.

Claude can read performance, stock alerts, live Shopify inventory and email data for the clients you can access. It can suggest tags for up to 50 emails per request, and owners and admins can approve tags through Claude. Use the `review_emails` prompt to tag unreviewed sends or `email_test_ideas` to find tests to run. To remove access, select **Revoke** under **Settings → Connected apps**. [MCP server setup](RUN.md#mcp-server-for-claude)

</details>

<details>
<summary>GraphQL session behavior</summary>

`login` and `signup` return a short-lived access JWT and an opaque refresh token. `refresh(refreshToken: String!)` atomically rotates the token within the same session. Invalid, expired, rotated and revoked tokens return `UNAUTHENTICATED` with the message `Invalid refresh token`. Reusing a retained rotated token within 60 seconds returns that error and leaves the session active. Later reuse revokes the session. The frontend coordinates refresh and logout across tabs using the latest shared token.

`logout(refreshToken: String): Boolean!` accepts any retained refresh token for the session, even after the access JWT expires. It revokes refresh tokens for that session and always returns `true`, including for missing or unknown tokens. Access JWTs stay valid until expiry (`JWT_ACCESS_TTL`, 15 minutes by default). Successful rotation prunes expired token hashes from that session. [Backend implementation](backend/src/resolvers.ts) · [Frontend session handling](frontend/src/lib/session.ts)

</details>
