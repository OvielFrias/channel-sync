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
| `clientsOverview` | 1 200 ms | 25 000 ms |
| `stockAlerts` | 150 ms | 600 ms |
| `notifications` | 150 ms | 600 ms |
| `clientOverview` | 250 ms | 800 ms |
| `clientOverviewYear` | 300 ms | 1 500 ms |
| `integrations` | 120 ms | 300 ms |
| `metaDailyStats` | 120 ms | 500 ms |
| `shopifyDailyStats` | 120 ms | 500 ms |

These are set from measurement on one development machine (a WSL2 box) plus a wide margin, because
the point is to catch a tenfold regression on a shared CI runner rather than to hold a number.

## Recorded results

Measured with `PERF_RUNS=20 PERF_WARMUP=3`, 90 days of data, in milliseconds.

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

## Known cost in `clientsOverview`

`clientsOverview` is by far the slowest read, and it grows linearly with the number of clients and
the number of days of stored metrics: about 0.2 s at 10 clients, 3 s at 100 and 12–19 s at 500 with
90 days of data.

The cause is the amount of row traffic, not a missing index. The query reads every stored Meta and
Shopify daily row in the 60-day comparison window (roughly 150,000 rows at the 500-client tier) and
the libsql adapter that Prisma uses spends roughly 20–30 µs turning each row into a JavaScript
object. A CPU profile of the 200-client tier attributes about 54% of the time to
`LibsqlStatement#getReport`, and `EXPLAIN QUERY PLAN` shows the reads already use the covering
`Metric_integrationId_metricKey_granularity_sourceKey_attributionKey_currency_isMock_key` index, so
adding an index would not help.

What would help, in rough order of payoff, if this needs to get faster:

1. Aggregate the 30-day and previous-30-day totals in SQL (a `groupBy` per metric and integration)
   instead of loading rows and summing them in JavaScript. The per-day rows are only needed for the
   `days` array on the client detail query, not for the portfolio summaries.
2. Give `clientsOverview` its own leaner read: the portfolio table only shows totals, currency,
   channel presence and `lastDataAt`, none of which need per-day rows.
3. Cache a client's summary for a short time, invalidated by the existing `dataRevision`.

None of these is a small, safe change, so the check reports the cost and the budgets accommodate it
rather than shipping a rewrite with the tests.

## Two limits worth knowing

- `clients` answers at most 100 rows per call and paginates with `after`.
- `clientsOverview` and `allIntegrations` cap at 500 clients (`take: 500` in
  `backend/src/client-resolvers.ts`). A portfolio larger than 500 clients is silently truncated by
  the dashboard query; the perf check's 500-client tier is exactly at that cap.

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
