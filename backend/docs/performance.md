# Backend performance check

`backend/scripts/perf-graphql.ts` (run with `cd backend && npm run test:perf`) times the GraphQL
reads the dashboard makes, against seeded tiers of clients, and fails when a query's p95 exceeds its
budget or when the cost grows much faster than the number of clients.

It is a trend and regression check, not a benchmark: the numbers move with the machine, so the
budgets are deliberately generous and the tier-to-tier growth check carries most of the signal.

## What it does

1. Creates a temporary SQLite database and applies every migration with `prisma migrate deploy`, the
   same command the deployment uses.
2. Seeds tiers of clients (10, 100 and 500 by default). Each client gets a Shopify, a Meta Ads and a
   Klaviyo integration, 90 days of daily metrics on all three, two Shopify order events a day, a
   campaign window total, two alerts and a stock rule. The 500-client tier is about 630,000 metric
   rows and 1,500 integrations.
3. For each tier, runs each query through the real Apollo server with an admin context: a few
   warm-up runs, then 20 measured runs.
4. Reports p50, p95 and max per query per tier, compares p95 with the budget, and compares each
   tier's p95 with the previous tier's to catch a per-client round trip (an N+1) that is still
   inside the absolute budget.
5. Writes the results as JSON when `PERF_JSON` names a path.

Each tier starts from a clean database, so a smaller tier never measures rows left by a larger one.

## Queries measured

| Name | What it stands for |
| --- | --- |
| `clients` | The client list (one page of at most 100). |
| `clientsOverview` | The dashboard's first paint: every visible client summarised over 30 days, with the previous 30 days for comparison. |
| `stockAlerts` | The unresolved low-stock alerts the dashboard cards read. |
| `notifications` | The alert feed: one page of 50 with the unread count. |
| `clientOverview` | One client's detail tab over 30 days: per-day rows, campaign sends, totals, channel summaries. |
| `clientOverviewYear` | The same client over 360 days, exercising the long-window path. |
| `integrations` | The client's connected accounts. |
| `metaDailyStats` | One Meta account's stored days with ratios. |
| `shopifyDailyStats` | One Shopify store's stored days with AOV and CVR. |

## Budgets

Budgets interpolate on a log scale between a small-tier base and the largest tier, then are
multiplied by `PERF_BUDGET_SCALE`. They are in `BUDGETS` in `scripts/perf-graphql.ts`.

| Query | 10 clients | 500 clients |
| --- | --- | --- |
| `clients` | 120 ms | 300 ms |
| `clientsOverview` | 250 ms | 2 000 ms |
| `stockAlerts` | 150 ms | 600 ms |
| `notifications` | 150 ms | 600 ms |
| `clientOverview` | 250 ms | 800 ms |
| `clientOverviewYear` | 300 ms | 1 500 ms |
| `integrations` | 120 ms | 300 ms |
| `metaDailyStats` | 120 ms | 500 ms |
| `shopifyDailyStats` | 120 ms | 500 ms |

These are set from measurement on one development machine (a WSL2 box) plus a wide margin, because
the point is to catch a tenfold regression on a shared CI runner rather than to hold a number.

`clientsOverview` was 1 200 ms and 25 000 ms before the portfolio read was moved into SQL (see
[From rows to sums](#from-rows-to-sums-in-clientsoverview) below). The largest tier now measures
about 0.8 s, so its budget is roughly 2.3× the measured p95; the 10-client tier is mostly connection
overhead and mostly noise, so it keeps a wider margin.

## Recorded results

Measured with `PERF_RUNS=20 PERF_WARMUP=3`, 90 days of data, in milliseconds.

After the portfolio read moved to SQL (the current budgets):

| Query | 10 p50 | 10 p95 | 100 p50 | 100 p95 | 500 p50 | 500 p95 |
| --- | --- | --- | --- | --- | --- | --- |
| `clients` | 9.2 | 15.9 | 7.1 | 11.8 | 9.2 | 15.9 |
| `clientsOverview` | 24.9 | 29.5 | 157.7 | 181.2 | 810.7 | 867.2 |
| `stockAlerts` | 4.5 | 5.2 | 8.5 | 10.5 | 14.6 | 16.9 |
| `notifications` | 5.8 | 6.1 | 7.1 | 9.3 | 9.4 | 11.7 |
| `clientOverview` | 26.9 | 32.7 | 24.1 | 26.8 | 24.4 | 27.4 |
| `clientOverviewYear` | 35.6 | 39.7 | 32.5 | 34.8 | 32.5 | 36.1 |
| `integrations` | 5.6 | 6.6 | 4.7 | 5.1 | 4.9 | 5.4 |
| `metaDailyStats` | 8.6 | 12.4 | 7.0 | 7.5 | 7.3 | 9.2 |
| `shopifyDailyStats` | 6.5 | 9.2 | 5.4 | 7.4 | 5.4 | 7.7 |

Before it (the numbers the old budgets were set from):

| Query | 10 p50 | 10 p95 | 100 p50 | 100 p95 | 500 p50 | 500 p95 |
| --- | --- | --- | --- | --- | --- | --- |
| `clients` | 6.0 | 13.3 | 8.0 | 16.6 | 27.1 | 56.4 |
| `clientsOverview` | 195 | 226 | 3 055 | 3 456 | 12 238 | 18 635 |
| `stockAlerts` | 4.8 | 5.6 | 16.4 | 28.4 | 22.5 | 40.9 |
| `notifications` | 5.9 | 10.5 | 13.7 | 17.8 | 18.9 | 38.3 |
| `clientOverview` | 25.4 | 27.8 | 43.7 | 48.0 | 44.5 | 64.7 |
| `clientOverviewYear` | 33.9 | 36.8 | 58.6 | 108.9 | 61.1 | 126.8 |
| `integrations` | 5.2 | 6.0 | 8.3 | 9.7 | 8.8 | 12.8 |
| `metaDailyStats` | 9.8 | 15.0 | 10.3 | 17.2 | 17.4 | 32.4 |
| `shopifyDailyStats` | 7.3 | 9.9 | 10.2 | 16.2 | 9.3 | 15.0 |

The other queries move with the machine and the seed order, so their two tables are not a
comparison; the `clientsOverview` row is.

## From rows to sums in `clientsOverview`

`clientsOverview` used to be by far the slowest read, and it grew linearly with the number of clients
and the number of days of stored metrics: about 0.2 s at 10 clients, 3 s at 100 and 12–19 s at 500
with 90 days of data.

The cause was row traffic, not a missing index. The query read every stored Meta and Shopify daily
row in the 60-day comparison window (roughly 150,000 rows at the 500-client tier) and the libsql
adapter that Prisma uses spent roughly 20–30 µs turning each row into a JavaScript object: a CPU
profile of the 200-client tier attributed about 54% of the time to `LibsqlStatement#getReport`, and
`EXPLAIN QUERY PLAN` showed the reads already used the covering
`Metric_integrationId_metricKey_granularity_sourceKey_attributionKey_currency_isMock_key` index.

It now sums in SQL (`services/client-overview-summary.ts`), grouped per client, and only the buckets
come back — a handful of rows per client instead of a row per metric per day:

1. **One grouped statement per platform scope**, over both periods at once, with a `SUM(CASE ...)`
   column per period. A period with no rows sums to `NULL`, which is how "no sessions stored"
   stays distinguishable from a stored zero.
2. **The real-over-mock rule is a `real_days` CTE** of the integration days that have a real row, and
   mock rows on those days are dropped — the rule is per integration *day*, even across metrics, so
   it cannot be a `WHERE isMock = 0`. The join is only added when the scope holds mock rows at all.
3. **Shopify order events still fill days without daily rows.** They are bucketed into the client's
   reporting timezone, which SQLite cannot do, so the events of integrations whose daily rows miss a
   day are read and bucketed in JavaScript. Only those integrations are read, so a complete store
   costs nothing extra.
4. **`lastDataAt` is one grouped pass** (`MAX(periodStart)` and the real-row `MAX`) instead of two
   `groupBy`s over every stored row of the portfolio.
5. **The 500-client cap became pagination.** `clientsOverview` takes `limit`/`after` exactly like
   `clients` and defaults to a page of 500, so nothing that used to work changes; the dashboard hook
   follows the pages to the end, and `clients` — which pages at 100 — is followed the same way so a
   name is available for every summary.

The sums are exact integers until the final conversion, so a total can differ from the old float
accumulation only below the sixth decimal, which `cleanNum` rounds away either way. A test
(`tests/client-overview-sql.test.ts`) keeps the two paths identical on a seeded portfolio with two
integrations per platform, missing days, stored zeros, superseded and used mock rows, order events
near a timezone boundary and a mixed-currency client.

What is still linear in clients, in rough order: the per-client `Integration` read, the grouped
sums, and the response serialisation. Caching a client's summary for a short time, invalidated by
the existing `dataRevision`, is the next step if this is ever not fast enough.

## Two limits worth knowing

- `clients` answers at most 100 rows per call and paginates with `after`.
- `clientsOverview` answers 500 clients per call by default (up to 500 with `limit`) and paginates
  with `after`, the last `clientId` of the page. The dashboard follows the pages. `allIntegrations`
  still caps at 500 with no way to page past it, so a portfolio larger than 500 clients sees a
  truncated integration list there.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `PERF_TIERS` | `10,100,500` | Comma-separated client counts to measure. |
| `PERF_RUNS` | `20` | Measured runs per query per tier. |
| `PERF_WARMUP` | `3` | Warm-up runs per query per tier. |
| `PERF_DAYS` | `90` | Days of daily metrics per client. |
| `PERF_JSON` | unset | Path to write the results JSON. |
| `PERF_BUDGET_SCALE` | `1` | Multiplier on every budget; below 1 tightens, above 1 loosens. |
| `PERF_KEEP` | unset | `yes` keeps the temporary database instead of deleting it. |

A quick local run: `PERF_TIERS=10 PERF_RUNS=5 PERF_WARMUP=1 npm run test:perf`.

## CI

`.github/workflows/perf.yml` runs the check on every pull request and on `workflow_dispatch`,
uploads the JSON as the `perf-results` artifact and adds a results table to the run summary. The job
fails only when the script does: a p95 over budget, or a superlinear jump between tiers.
