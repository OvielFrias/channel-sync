# Meta Ads connector (issue #19)

Each client ad account is read with a Meta Business system-user token that has only the
`ads_read` permission. The token is checked against the ad account once, then stored encrypted
(`src/services/secret-box.ts`) on `MetaCredential`. It is never exposed through GraphQL. There is
no OAuth install flow: the token is generated once in Meta Business Settings.

## How it fits together

    meta:register script -> Meta checks the token -> Integration (timezone, currency) + encrypted token

    syncMetaInsights (admin)   -> account-level daily insights for the last N closed days -> importMetrics
    metaDailyStats query       -> stored daily rows, with ratios calculated on read
    metaTodayInsights query    -> today's numbers live from Meta, cached 5 minutes, never stored

Files:
- src/services/meta-insights.ts: Graph API client (pinned version), daily insights with paging, account registration.
- src/services/meta-metric-mapping.ts: `metaDailyBatch`, daily values to day-grain metric rows.
- src/meta-resolvers.ts: syncMetaInsights, metaDailyStats, metaTodayInsights.
- scripts/register-meta-account.ts: `npm run meta:register`.
- src/services/meta-ads.ts: the stub fixtures, still used by mock mode and the `metaAdsInsights` query.

## Connecting an ad account

1. In `.env`, set `CREDENTIAL_ENCRYPTION_KEY` (`openssl rand -base64 32`) if it is not set already.
2. Pick the Business portfolio that owns the ad account, or that the client has shared the ad
   account with as a partner.
3. At developers.facebook.com, create an app of type Business and connect it to that portfolio.
4. In Business Settings > Users > System users, add a system user. Assign it the ad account with
   view-only access (view performance), and assign it the app.
5. Generate a token for the system user with only the `ads_read` permission and no expiry.
   Keep it out of chat, tickets and shell history.
6. Copy the ad account ID from Ads Manager. It is the number after `act=` in the URL; we store it as `act_<number>`.
7. Create the client in our app (createClient), then register the account. The token comes from
   the environment:

       META_ACCESS_TOKEN=<system-user-token> npm run meta:register -- <our-client-id> act_<number>

   The script prints the integration id. It reads the account's timezone and currency from Meta.
   Re-running it for the same account replaces the token.
8. As an admin, store the last 7 closed days:

       mutation { syncMetaInsights(integrationId: "<id>", isMock: false) }

   `isMock` defaults to `true` so the prototype UI keeps working on stub data.

## What is stored

One row per metric per closed account day (`day:YYYY-MM-DD` in the ad account's timezone).

| Stored metric | Graph API field | Ads Manager column |
|---|---|---|
| `ad_spend` | `spend` | Amount spent |
| `impressions` | `impressions` | Impressions |
| `clicks` | `clicks` | Clicks (all) |
| `link_clicks` | `inline_link_clicks` | Link clicks |
| `reach` | `reach` | Reach |
| `landing_page_views` | `actions[landing_page_view]` | Landing page views |
| `content_views` | `actions[omni_view_content]` | Content views |
| `adds_to_cart` | `actions[omni_add_to_cart]` | Adds to cart |
| `checkouts_initiated` | `actions[omni_initiated_checkout]` | Checkouts initiated |
| `conversions` | `actions[omni_purchase]` | Purchases |
| `conversion_value` | `action_values[omni_purchase]` | Purchases conversion value |

- Money is in the ad account currency, stored on the Integration at registration. A sync fails if
  Meta ever reports a different currency.
- The five attributed metrics (content views through purchase value) carry the attribution key
  `purchase:7d-click:1d-view:impression-time`. The rest use `none`.
- A value Meta does not return for a day is left out, not stored as zero.
- `reach` counts unique people per day. Do not add days together for a weekly reach.
- Today is never stored, because its numbers keep changing until the day ends.
- ROAS, CPA, CTR (link clicks / impressions), CPC (spend / link clicks), CPM, frequency, cost per
  add to cart and cost per checkout are calculated on read and never stored. Each is null when its
  divisor is missing or zero.

## Attribution and re-pulls

Requests use `use_unified_attribution_setting=true`, so results follow each ad set's own
attribution setting, the same numbers Ads Manager shows by default. The stored attribution key
assumes the account's ad sets use 7-day click / 1-day view.

Purchases can be credited to a day for up to 7 days after a click. Each sync re-pulls the last 7
closed days (`days`, max 60) and overwrites them, so a day keeps updating until its window has
passed. Run the sync daily; if syncs stop for more than a week, run one with a larger `days` to
catch up.

Account-level insights are one Graph API request per account per sync (more only if Meta pages the
response), so a daily sync across many clients stays far below Meta's rate limits.

## Limits and open checks

- Not yet checked against a real ad account. Before relying on the numbers, compare one fully
  matured day and the two most recent days with Ads Manager at account level, same dates, with
  the attribution setting column showing 7-day click or 1-day view.
- Confirm that the `omni_*` action types match the Ads Manager columns above. `omni_purchase`
  combines website, app and offline purchases; `purchase` is narrower.
- If an account's ad sets use a different attribution setting, the stored attribution key is wrong
  for that account. A follow-up could read the setting from the ad sets and key rows by it.
- Graph API version is pinned in `src/services/meta-insights.ts`. Meta retires each version about
  two years after release.
