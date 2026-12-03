# ChannelSync

ChannelSync is a marketing analytics dashboard for e-commerce agencies. It brings each client's Shopify, Meta Ads, and Klaviyo or Omnisend data into one workspace so account managers can see which clients need attention and what to check next.

## Quick start

Install Bun, Make, and OpenSSL. From the repository root, start the development app.

```bash
make run
```

The setup installs dependencies, applies SQLite migrations, seeds the demo workspace, and starts the [dashboard](http://localhost:5173) and [GraphQL API](http://localhost:4000/).

### Demo accounts

Use the **Demo accounts** buttons on the sign-in page or enter these development credentials.

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@example.com` | `admin1234` |
| Account manager | `user@example.com` | `user1234` |

The account manager sees only assigned clients. To reload the sample data, sign in as the admin and select **Seed demo data** in the sidebar.

For Docker development, environment settings, or running services separately, see [the run guide](RUN.md).

## What you can do

- **Prioritize client work.** The Overview ranks clients that need investigation and shows what flagged each client and what to check next.
- **Compare performance.** Use Trends to track Shopify revenue, Meta Ads spend, blended ROAS (MER), and blended CPA for one client or across the portfolio. Configure thresholds for MER, CPA, and low stock.
- **Monitor inventory and margins.** Business Health compares stock runway with reorder lead times and actual Meta ROAS with break-even ROAS. It uses configured expenses and product costs. [Business Health formulas](docs/business-health-formulas.md)
- **Review email performance.** See revenue and orders from Klaviyo or Omnisend, preview emails, and group results by approved campaign tags.
- **Record client context.** Keep notes on promotions and site tests, with dates, links, status, and results.
- **Manage workspace access.** Owners and admins can invite teammates and manage client access. Developer tools include a normalized metrics explorer and a Math Lab for statistical analysis.

## Self-hosting

Deploy with Docker Compose and automatic HTTPS, either on a single domain or with the frontend and API hosted separately. [Self-hosting guide](SELF_HOSTING.md)

Before real stores use it, work through the [before going live checklist](SELF_HOSTING.md#before-going-live): a one-time refund backfill, password reset email, Shopify privacy webhooks, and a security contact.

After the first operator account is created, production signup is invitation-only by default. Operators can enable public signup with `ALLOW_PUBLIC_SIGNUP=true`. Demo accounts are available in development. Password reset email requires SMTP settings; see the [self-hosting guide](SELF_HOSTING.md#password-reset-email).

## Using ChannelSync from Claude

1. In ChannelSync, open **Settings → Connected apps** and copy the connector URL.
2. In Claude.ai or Claude Desktop, open **Settings → Connectors → Add custom connector** and paste the URL. In Claude Code, run `claude mcp add --transport http channelsync <url>`, then use `/mcp` to sign in.
3. Sign in to ChannelSync in the browser Claude opens. Review the app's reported name and return address before approving.

Claude can read performance, stock alerts, live Shopify inventory, and email data for the clients you can access. It can suggest tags for up to 50 emails per request. Owners and admins can explicitly approve tags through Claude. Email Insights uses approved tags.

Use the `review_emails` prompt to tag unreviewed sends or `email_test_ideas` to identify tests to run. To remove access immediately, select **Revoke** under **Settings → Connected apps**. [MCP server setup](RUN.md#mcp-server-for-claude)

## Development

The frontend uses React, TypeScript, and Vite. The backend uses Apollo GraphQL, Prisma, and SQLite. The MCP connector exposes selected GraphQL operations.

For local password-reset development, request a reset from the login page and copy the one-time URL printed in the backend log. No email is sent unless SMTP is configured. Local accounts live in the developer's SQLite database; they are not shared with other developers or a deployed instance.

Run these checks from the repository root after `make setup`. The npm commands require Node.js and npm.

```bash
(cd backend && npm test && npm run typecheck && npm run build)
(cd frontend && npm test && npm run lint && npm run build)
```

Connector guides cover setup, what gets synced, and metric definitions. [Shopify](backend/docs/shopify-connector.md) · [Meta Ads](backend/docs/meta-connector.md) · [Klaviyo and Omnisend](backend/docs/email-connector.md)

<details>
<summary>GraphQL session behavior</summary>

`login` and `signup` return a short-lived access JWT and an opaque refresh token. `refresh(refreshToken: String!)` atomically rotates the token within the same session. Invalid, expired, rotated, and revoked tokens return `UNAUTHENTICATED` with the message `Invalid refresh token`. Reuse of a retained rotated token within 60 seconds returns that error and leaves the session active. Later reuse revokes the session. The frontend coordinates refresh and logout across tabs using the latest shared token.

`logout(refreshToken: String): Boolean!` accepts any retained refresh token for the session, even after the access JWT expires. It revokes refresh tokens for that session and always returns `true`, including for missing or unknown tokens. Access JWTs stay valid until expiry (`JWT_ACCESS_TTL`, 15 minutes by default). Successful rotation prunes expired token hashes from that session. [Backend implementation](backend/src/resolvers.ts) · [Frontend session handling](frontend/src/lib/session.ts)

</details>
