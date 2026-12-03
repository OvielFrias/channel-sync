# Test coverage map

Maps every claim in the API/test plan to the test(s) that prove it. Backend tests run through
`cd backend && npm test`, which applies every migration to a fresh SQLite database and runs
`backend/tests/*.test.ts` plus `backend/src/services/*.test.ts`. Frontend tests run through
`cd frontend && npm test`.

All integration tests use the real database, the real Prisma client and the real Apollo server with
real resolvers. Only third-party HTTP APIs (Shopify, Meta, Klaviyo, Omnisend) are stubbed.

## Claim coverage

| Claim | Test file | Test name(s) |
| --- | --- | --- |
| Login, token refresh, session persistence and logout | `backend/tests/auth-sessions.test.ts` | `refresh rotates a hashed token, preserves identity, and rejects immediate reuse without revoking the session`; `logout revokes only the presented session and is safe to repeat`; `expired and malformed tokens have the same unauthenticated contract`; `logout without a usable token succeeds without changing other sessions`; `concurrent refresh requests consume the original token exactly once`; `failed token issuance rolls back consumption of the refresh token`; `logout racing refresh revokes the session in either ordering`; `failure after inserting a successor rolls back the user, successor, and consumption marker`; `logout with an older rotated token revokes only that login session`; `late replay revokes the session without affecting other logins or users`; `rotation prunes expired rows only within its own session` |
| Login, renewal and logout over HTTP, and session persistence across a refresh | `backend/tests/auth-http-flow.test.ts` | `login returns a session that carries the caller's scope, and the same credentials fail once they are wrong`; `the session survives a token refresh and ends at logout; the old refresh token stops working`; `a token for a user who can no longer be found is rejected at the database, not trusted from the JWT` |
| Restricted users see and query only their assigned clients (list **and** by id) | `backend/tests/client-access-scope.test.ts` | `an analyst lists only assigned clients; the owner and an admin list the whole organization`; `an analyst querying an unassigned client by id is refused on every per-client read`; `list queries never include a client the caller cannot read`; `assigning the client grants reads immediately, and unassigning takes them back on the same JWT` |
| Owners/admins see the full portfolio | `backend/tests/client-access-scope.test.ts` | `an analyst lists only assigned clients; the owner and an admin list the whole organization`; `list queries never include a client the caller cannot read` |
| An organization never sees another organization's clients, metrics, alerts, rules or notifications | `backend/tests/tenant-isolation.test.ts` | `each organization reads only its own clients, metrics and overview totals`; `a stored metric and its daily stats are refused through another organization's integration id`; `notifications, unread counts and stock alerts never cross organizations`; `alert rules and other client configuration are readable only inside their organization`; `email performance and stored email rows are scoped to the organization`; `an organization-scoped argument cannot select another tenant's clients`; `another organization's alert ids in a batch read are ordinary empty results, not errors` |
| Cross-organization and cross-client refusals on writes | `backend/tests/client-access-scope.test.ts` | `every client-scoped mutation refuses an unassigned or foreign client without writing` |
| Shopify sync stores rows and the portfolio/overview query returns them | `backend/tests/sync-readback.test.ts` | `Shopify daily rows are stored for closed days only and the portfolio query returns them`; `the client detail query returns the same numbers per day and per channel` |
| Meta Ads sync stores rows and the overview query returns them | `backend/tests/sync-readback.test.ts` | `Meta closed account days are stored at account midnight with the purchase attribution`; `the client detail query returns the same numbers per day and per channel` |
| Email sync (Klaviyo **and** Omnisend) stores rows and the overview query returns them | `backend/tests/sync-readback.test.ts` | `Klaviyo and Omnisend daily totals reach the portfolio query beside the other channels`; `the client detail query returns the same numbers per day and per channel` |
| Alerts trigger when ROAS/MER or CPA cross their thresholds, both directions | `frontend/src/lib/client-health.test.ts`; `backend/tests/alert-thresholds.test.ts` | `flags bad when spend > 0 and MER is below MER_FLOOR (2.0)`; `flags bad when blended CPA breaches rules.cpaCeiling`; `recovers in both directions: a breach on either side alone clears when its value returns to the threshold`; backend `MER and CPA arrive at the rules exactly at their thresholds and move the right way past them` |
| Alert behaviour exactly at the threshold | `frontend/src/lib/client-health.test.ts` | `treats MER equal to the floor as healthy, because the rule is "below"`; `breaches MER one hundredth below the floor`; `treats blended CPA equal to the ceiling as healthy, because the rule is "above"`; `breaches CPA one hundredth above the ceiling`; `warns at a drop exactly equal to the percentage threshold`; `stays stable just under the drop threshold` |
| Thresholds survive the round trip through the query exactly | `backend/tests/alert-thresholds.test.ts` | `MER and CPA arrive at the rules exactly at their thresholds and move the right way past them`; `a MER drop lands exactly on the percentage the rule compares` |
| Server-side break-even ROAS alert, both directions and exactly at break-even | `backend/tests/alert-thresholds.test.ts` | `the break-even ROAS alert opens only below break-even and reopens as a new alert after recovering`; `a disabled ROAS rule opens nothing and closes an alert it had opened`; `a failed Shopify read cannot be read as recovery for the ROAS alert` |
| Re-running a Shopify sync changes nothing | `backend/tests/sync-idempotency.test.ts` | `re-running the Shopify daily sync leaves every stored row exactly as it was`; `re-running the Shopify order history sync leaves stored orders, lines and refunds as they were` |
| Re-running a Meta sync changes nothing | `backend/tests/sync-idempotency.test.ts` | `re-running the Meta sync leaves every stored row exactly as it was` |
| Re-running a Klaviyo/Omnisend sync changes nothing | `backend/tests/sync-idempotency.test.ts` | `re-running each email sync leaves stored metrics and campaign rows exactly as they were` |
| All connectors run twice leave the metric table unchanged | `backend/tests/sync-idempotency.test.ts` | `all four connectors run twice in a row leave the whole metric table unchanged` |
| Third-party 429 with Retry-After is waited out and retried | `backend/tests/sync-failures.test.ts`; `backend/tests/email-reports.test.ts` | `a Klaviyo 429 honours Retry-After and completes; a lasting 429 fails with a rate-limit message`; `Klaviyo: a 429 waits for Retry-After and retries`; `an Omnisend 429 is retried once and then fails without writing anything` |
| Third-party 5xx fails cleanly with a clear error and writes nothing | `backend/tests/sync-failures.test.ts`; `backend/src/services/meta.test.ts` | `a Shopify 5xx fails the sync with a clear message and stores nothing`; `a Meta 5xx fails the sync with a clear message and leaves the stored days alone`; `a Meta gateway error with no JSON body still fails the sync without writing rows`; `a Klaviyo 5xx during the report read stores nothing and reports the status`; `an Omnisend 429 is retried once and then fails without writing anything` (5xx half); `a currency change or a Graph API error fails the whole sync with a clear message` |
| A rate limit asking for an unreasonable wait fails fast, never sleeps | `backend/tests/sync-failures.test.ts` | `a provider 429 that asks for a wait longer than a minute fails at once instead of sleeping` |
| Shopify GraphQL throttling leaves no partial data | `backend/tests/sync-failures.test.ts` | `a Shopify GraphQL THROTTLED error fails the sync without writing any rows`; `a Shopify 429 with Retry-After is not retried for a plain request but leaves nothing behind` |

## Edge cases

| Edge case | Coverage |
| --- | --- |
| Reversed/invalid date ranges | `backend/tests/client-overview.test.ts`: `validation: rejects non-YYYY-MM-DD dates, inverted ranges, invalid calendar dates, and > 366 days`; `clientsOverview validation: rejects non-YYYY-MM-DD dates, inverted ranges, invalid calendar dates, and > 366 days`; `backend/tests/email-reports.test.ts`: `a from/to range limits the totals to its days and the campaigns to those sent in it; automations stay` (reversed, partial, malformed and too-long ranges). Randomised range generation: see `test/fast-check-boundaries` branch |
| Empty/duplicate client IDs | Empty results for an authorised-but-empty client and for a foreign filter: `backend/tests/notification-operations.test.ts`: `visibility follows organization role and client assignments`; `backend/tests/client-overview.test.ts`: `clientsOverview: client with no integrations included with zero totals and null lastDataAt`. Duplicate ids inside one batch: `backend/tests/client-data.test.ts`: `invalid batches roll back, and wrong/disabled accounts cannot import` (duplicate observation); `backend/tests/email-reports.test.ts`: `a call takes 1 to 50 distinct emails, and SUGGEST only from a Claude token` (repeated `activityId`). Randomised id generation: see `test/fast-check-boundaries` branch |
| Extreme thresholds | `backend/tests/alert-rules.test.ts`: `out-of-range values are rejected without changing anything` (0 and 101 for `roasDrop`, 0.05 and 21 for `merFloor`, 0 and 100 001 for `cpaCeiling`, and the exact accepted boundaries); `backend/tests/stock-alerts.test.ts`: `a threshold outside the allowed range is rejected`. Randomised thresholds: see `test/fast-check-boundaries` branch |
| Oversized filter strings | Length caps are enforced by `boundedText` (`backend/src/access.ts`); GraphQL-level limits (body size, parser tokens, query depth) are covered by `backend/tests/request-limits.test.ts`. Per-field maximum-length cases for free-text inputs: see `test/fast-check-boundaries` branch |
| Rapid repeated sync | `backend/tests/sync-idempotency.test.ts`: `all four connectors run twice in a row leave the whole metric table unchanged`; `backend/tests/client-data.test.ts`: `daily imports retry safely, correct values, and preserve separate dates`. Randomised concurrent repetition: see `test/fast-check-boundaries` branch |

## Conventions these tests follow

- One database file per test file, under `CHANNELSYNC_TEST_DIR`, so `node --test` can run the files
  in parallel processes without interference.
- Every migration is applied from `prisma/migrations`, so a test exercises the schema a deployment
  would create.
- `fetch` is replaced only for provider hosts; each stub asserts that its credential arrived in a
  header and never in a URL.
- Writes that must not happen are checked against a full-table snapshot, not just a row count, so a
  changed value fails as loudly as an inserted row.
- `SYNC_SCHEDULE=off` in the test environment keeps background first syncs out of tests that are not
  about syncing.
