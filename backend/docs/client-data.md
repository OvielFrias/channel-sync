# Client data, organizations and connector imports (issues #5, #17 and #21)

Each agency is an Organization that owns clients and has OrganizationMemberships.
Move Fwd is the initial organization; other organizations have isolated client data.
The existing personal Dataset/AnalysisJob features retain their original ownership.

## Access rules

| Action | Organization ANALYST | Organization OWNER / ADMIN |
| --- | --- | --- |
| Read client metrics, notes, Shopify data and safe integration metadata | Assigned clients in that organization | All clients in that organization |
| Create/update clients, assign analysts, disable integrations, trigger sync | No | Within that organization |
| Register a new integration account | No | Requires platform ADMIN as well, or trusted operator registration |
| Create/update/delete client notes | Accessible clients | Accessible clients |
| Manually edit imported metrics | No | No |
| Read credentials through GraphQL | No | No |

Global User.role ADMIN is reserved for platform operations (such as operator
bootstrap and the existing demo-seed endpoint). It does not bypass organization
membership or grant client access. Organization OWNER/ADMIN can be global USER.
Client assignments grant access only with a current ANALYST membership in the
client's organization. A stale assignment after removal from an organization
grants nothing; assigning another organization's user is rejected.

Provider account IDs remain unique globally. Until the application has verified
provider-account ownership, createIntegration is restricted to a platform ADMIN
who also manages the target client's organization. An ordinary organization
manager cannot reserve an account. Duplicate account bindings return a generic
FORBIDDEN error without exposing another organization's binding. Shopify stores are
bound by registerShopifyStore (OWNER or ADMIN of the client's organization) or the
trusted operator command shopify:register. Store ownership is proven only at install,
when the store owner approves the organization's own app and the callback is signed
with that app's secret; until then a registration only reserves the domain (see
docs/shopify-connector.md). New self-service
connector flows (including Meta #30) must prove account ownership with credentials
scoped to the organization before creating a binding.

Roles and memberships are read from the database on each operation. JWTs identify
a user; they do not grant permanent permissions. Signup creates USER with no client
or organization memberships. There is no self-promotion or public metric-import mutation.

## Organization migration and handover for issue #21

Migration 20261008000000_organizations creates org-move-fwd (Move Fwd), moves
all existing clients into it, makes existing global ADMINs its OWNERs, and gives
users with existing client assignments an ANALYST membership. Existing assignments,
integrations, encrypted Shopify credentials, metrics, notes and personal records
are preserved. Unassigned USERs receive no organization membership. New Client
records must supply organizationId; deleting an organization with clients is rejected.

## Organization management API (issue #21)

Depends on the schema above. Every operation resolves authority from current
database membership, never from JWT role claims. Management requires OWNER or
ADMIN of the selected organization; a platform ADMIN is still an operator role
with no implicit grant.

| Operation | Effect |
|---|---|
| `createOrganization(name)` | Any signed-in user; the creator becomes the first OWNER |
| `setOrganizationMember(email, role, organizationId?)` | Add an account by email, or change a role; idempotent per role |
| `removeOrganizationMember(userId, organizationId?)` | Remove a membership |
| `createClient(..., organizationId?)` | Already existed; omitted ID works only for a single managed organization |
| `setClientMembership(clientId, userId, assigned)` | Assign/unassign an ANALYST; requires an ANALYST in the client's organization |

`organizations` returns the caller's organizations with `myRole` and member/client
counts — the source for the organization selector and for hiding management
controls from ANALYSTs. `organizationMembers(organizationId?)` lists a managed
organization's members as OWNER, ADMIN, ANALYST. Omitting `organizationId` works
only when the caller manages exactly one organization; otherwise it is rejected.

Rules enforced here:

- **Last-owner protection**: an organization always keeps at least one OWNER, so
  removing or demoting the last OWNER is rejected.
- **Obsolete assignments are cleared** when a member's role leaves ANALYST or the
  membership is removed, so re-adding an ANALYST starts with no client grants.
- Members are added by an existing account's email; registration stays
  operator-only, and unknown emails are rejected without creating accounts.

createClient accepts organizationId. It can be omitted only when the caller
manages exactly one organization, preserving the current single-org UI. Multiple
managed organizations require an explicit ID. Clients expose organizationId;
ownership is immutable through updateClient. clientScope and managedClientScope
in src/access.ts filter using current membership relations in the database.
Use managedClientScope for sync/integration mutations, including Jake's Meta PR #30;
calling global admin() alone is no longer sufficient tenant authorization.

Integration account, client, timezone and credential binding are immutable through
GraphQL. Disable an integration to stop imports without losing history. Hard
deletion and reassignment workflows are deliberately not included in this MVP.
One platform account can belong to only one client.

## Local setup

Run commands from backend. Use npm.cmd instead of npm if PowerShell blocks
the npm.ps1 launcher.

1. npm ci
2. Configure DATABASE_URL and JWT_SECRET using your existing local environment.
   Do not commit environment files. Back up an existing database before migration.
   For a fresh local SQLite database on Windows, create the empty database file at the configured path first (without overwriting an existing file); the Prisma 6 engine on this machine otherwise reports a generic schema-engine error.
3. npx prisma generate
4. npx prisma migrate deploy
5. npm run dev (or npm run build followed by npm start)
6. Register the intended operator through the existing signup mutation.
7. Copy its returned user ID, then run:
   npm run admin:bootstrap -- <existing-user-id> <exact-email>

Bootstrap operates on the configured database and refuses if an admin already
exists. It grants a platform role only, not organization access. On a fresh
non-demo deployment, organization membership must be provisioned through trusted
operator tooling until #21 is available. Do not expose bootstrap as a web endpoint.
The demo seed grants the demo administrator OWNER and the demo user ANALYST in
org-channelsync-demo (ChannelSync Demo), separate from migrated Move Fwd clients.
It refuses to reuse existing demo email identities unless they belong exclusively
to the demo organization; this check precedes password resets and all seeding writes.
Legacy development databases whose demo users migrated into Move Fwd need a
separate demo database; do not remove real memberships to bypass this check.
The seed is development-only and must be disabled for production in #16 because
it creates/resets a known-password administrator.

The original client-metrics migration preserves users, tokens, datasets and jobs
and defaults users to USER. The organization migration preserves platform roles.

## For Jake and Antonio

Your connector handles OAuth/fetching. Our shared function handles metric validation,
ownership, exact numeric storage, and repeat imports:

    provider response -> your mapping function -> importMetrics(batch) -> SQLite

Files:
- src/services/metric-import.ts: MetricBatch, MetricObservation and importMetrics.
- src/services/meta-metric-mapping.ts: a concrete daily Meta mapping example.
- tests/client-data.test.ts: executable examples including refunds and DST.
- docs/shopify-connector.md: the Shopify OAuth connector built on this contract.

Use the integration ID from trusted backend configuration, not an unverified browser
request. The function checks that the enabled integration matches platform and
sourceAccountId. It has no public HTTP/GraphQL endpoint and does not fetch credentials.
A sync endpoint must require OWNER/ADMIN membership in the integration's client
organization and select a stored integration.

Example TypeScript (inside a backend module):

    import { importMetrics } from './services/metric-import.js';
    import { metaDailyBatch } from './services/meta-metric-mapping.js';

    await importMetrics(metaDailyBatch({
      integrationId: configuredIntegration.id,
      sourceAccountId: configuredIntegration.sourceAccountId,
      currency: 'USD',
      attributionKey: 'purchase:7d-click:1d-view:impression-time',
      isMock: true,
    }, [{
      date: '2026-09-29',
      periodStart: '2026-09-29T00:00:00Z',
      periodEnd: '2026-09-30T00:00:00Z',
      spend: '123.45',
      impressions: '1000',
      clicks: '50',
      conversions: '2.5',
      conversionValue: '250',
    }]));

This example uses a UTC source account. Supply actual source-local midnight
boundaries as offset-aware timestamps for other zones; do not assume every day
is 24 hours. Provide decimal strings from real providers. Converting the Meta
stub's numeric fixtures to strings is fine for explicitly mock examples, but
cannot recover precision already lost by parsing real money as Number.

The merged Meta stub (#9) uses Float output and mock dates. Its computed ROAS/CPA
are display values, not a production storage contract; live Meta remains in PR #30.

## Import contract

Every batch contains integrationId, platform, sourceAccountId, explicit isMock,
and 1..500 observations. A batch is atomic; callers can split larger fetches into
batches, but the whole fetch is not then atomic.

Each observation contains:
- metricKey, granularity, sourceKey and attributionKey.
- periodStart, and periodEnd for daily observations.
- value as unsigned decimal text; currency for monetary values.

| Platform | Metric keys | Scale |
| --- | --- | --- |
| Shopify | order_revenue, discount_amount, refund_amount | 6 |
| Shopify | order_count | 0 |
| Meta | ad_spend, conversion_value | 6 |
| Meta | impressions, clicks | 0 |
| Meta | conversions | 6 |

Refund amounts are positive magnitudes with their own dates, not negative revenue
edits. Metric values must fit a signed 64-bit SQLite integer after scaling.
Extra precision is rejected, not silently rounded. The six-place contract needs
connector-owner review if real provider data requires different precision.

Shopify order data can use event or daily grain once agreed; refunds must use event.
Meta uses daily account totals. One series cannot mix event and daily records.
Campaign breakdowns, live inventory/social counts and stored ratios are unsupported.

Stable keys:
- Orders: order:<provider-order-id>
- Refunds: refund:<provider-refund-id>
- Daily: day:YYYY-MM-DD in the integration's source timezone

A source key may be reused across metric keys (e.g. revenue and count for one order).
Retries replace the same observation rather than adding its value. Corrected event
timestamps update that event. Distinct days/refunds remain distinct.
Only conversions and conversion_value use an attribution definition. All other
metrics use attributionKey: 'none', preventing duplicated spend across attribution
windows. Define conversion action/window/reporting convention together in that key.

Currencies use uppercase three-letter codes; counts omit currency. Imports validate
the code format, not an exhaustive ISO currency registry. Do not change currency or
account/timezone identity for existing historical series without a reconciliation
plan: a changed currency represents a separate series.

Missing observations are NOT deleted, and failed fetches must not be converted into
zeroes. Explicit zero values update existing observations. Full-window replacement
and vanished-row handling require a connector-specific completeness policy.
The function does not calculate aggregate ratios or convert currencies.

## Queries and administration

All operations use the existing Authorization: Bearer <access-token> header.
The User response now includes role so a UI can display appropriate controls;
backend checks remain authoritative.

Admin examples:

    mutation {
      createClient(organizationId: "<org-id>", name: "Example client", reportingTimezone: "America/Denver") { id organizationId }
    }

    mutation {
      setClientMembership(clientId: "<client-id>", userId: "<user-id>", assigned: true)
    }

    mutation {
      createIntegration(clientId: "<client-id>", platform: "meta_ads",
        sourceAccountId: "<provider-account-id>", sourceTimezone: "UTC") { id }
    }

updateClient changes the name/display timezone; setIntegrationEnabled controls
imports. Credential setup must use trusted backend secret management, not these
public inputs. Shopify has encrypted per-integration credentials and OAuth from
PR #12; see shopify-connector.md. credentialRef remains a reserved server-side
reference. Organization scoping does not implement token rotation or a vault.

Read example:

    query {
      metrics(integrationId: "<integration-id>", metricKey: "ad_spend",
        granularity: "day", attributionKey: "none", currency: "USD",
        from: "2026-09-01T00:00:00Z", to: "2026-10-01T00:00:00Z", limit: 100) {
        id sourceKey periodStart periodEnd valueScaled scale unit currency isMock
      }
    }

Queries select one integration, metric, grain, attribution and currency. Real data
is the default; request isMock: true explicitly for demos. Do not combine fixture
and real series. valueScaled is a decimal integer string, not GraphQL Int/Float.
For example '123450000' at scale 6 is 123.45. Use exact arithmetic for totals and
convert only presentation values when a chart library requires Number.

clients and metrics use bounded ID-order pagination: pass the last returned id as
after to get the next page (limit 1..500, default 100). Sort by date for chart display.
integrations currently returns at most 500 connections for one client.
Date filtering is [from,to) on periodStart, not prorated overlap; query aligned
source-day windows. Display-timezone changes cannot rebucket daily source totals.

No arbitrary metric lookup, nested client fields or aggregate endpoint is exposed
yet. Any future endpoint must use the same current-role/membership checks.

## Validation

npm test uses disposable temporary databases. It deploys both migrations through
Prisma, tests upgrade preservation with legacy records, exercises GraphQL and an
actual local HTTP bearer-token path, and checks import precision/DST/retries.
npm run typecheck and npm run build verify the backend.

Known dependency follow-up: the baseline lockfile reports the high-severity
deepmerge-ts recursive-merge advisory through @prisma/config/prisma
(GHSA-ggr8-5vv4-36mx). No dependency versions were changed by this feature.
Review that tooling dependency separately instead of applying npm audit fix --force.

## Remaining coordination

Confirm provider account IDs, timezone/currency, conversion attribution definition,
Shopify event/daily grain and revenue/refund definitions, and complete-window re-sync
semantics with the connector owners before importing real data.
