# Client data and connector imports (issue #5)

This MVP serves Move Fwd and its clients. It does not model multiple agencies.
The existing personal Dataset/AnalysisJob features retain their original ownership.

## Access rules

| Action | USER | ADMIN |
| --- | --- | --- |
| Read client metrics and safe integration metadata | Assigned clients | All clients |
| Create/update clients, assign users, create/disable integrations | No | Yes |
| Manually edit imported metrics | No | No |
| Read credentials through GraphQL | No | No |

Roles and memberships are read from the database on each operation. JWTs identify
a user; they do not grant permanent permissions. Signup creates USER with no client
memberships. There is no self-promotion or public metric-import mutation.

Integration account, client, timezone and credential binding are immutable through
GraphQL. Disable an integration to stop imports without losing history. Hard
deletion and reassignment workflows are deliberately not included in this MVP.
One platform account can belong to only one client.

## Local setup

Run commands from proto/backend. Use npm.cmd instead of npm if PowerShell blocks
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
exists. Do not expose it as a web endpoint. Additional role-management/recovery
procedures are outside this feature.

The additive migration preserves users, tokens, datasets and jobs. Existing users
become USER; no account is silently promoted.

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
A future sync endpoint must require admin authority and select a stored integration.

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

The existing unmerged Meta PR #9 is not modified by this branch. Its Float output,
mock dates, and computed ROAS/CPA are not a production storage contract.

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
      createClient(name: "Example client", reportingTimezone: "America/Denver") { id }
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
public inputs. credentialRef is only a reserved server-side reference: this PR
does not implement a vault, OAuth token rotation or credential provisioning.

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
