# Meta Ads connector (issue #19)

One agency-level Meta token reads every client ad account shared with the agency's Business
portfolio. An admin connects it once in Settings, either with "Connect with Facebook" (OAuth,
scopes `ads_read` and `business_management`, token valid about 60 days) or by pasting a Business
system user token (`ads_read`, never expires). The token is checked with Meta, stored encrypted
(`src/services/secret-box.ts`) on the single `MetaConnection` row, and never returned by GraphQL.
Each client is then linked to its ad account from a dropdown.

## How it fits together

    Settings: startMetaOAuth (admin)          -> Facebook dialog -> GET /meta/callback -> long-lived token -> MetaConnection (encrypted, with expiresAt)
    Settings: connectMeta (admin)             -> pasted system user token -> Meta checks it -> MetaConnection (encrypted)
    Client Accounts: metaAdAccounts (admin)   -> ad accounts the token can read, with the client each is linked to
                     linkMetaAdAccount (admin) -> Integration with Meta's timezone and currency

    syncMetaInsights (admin)   -> account-level daily insights for the last N closed days -> importMetrics
    metaDailyStats query       -> stored daily rows, with ratios calculated on read
    metaTodayInsights query    -> today's numbers live from Meta, cached 5 minutes, never stored

Files:
- src/services/meta-insights.ts: Graph API client (pinned version), the agency token, daily insights, ad account listing and linking.
- src/services/meta-metric-mapping.ts: `metaDailyBatch`, daily values to day-grain metric rows.
- src/meta-resolvers.ts: the GraphQL operations above.
- src/services/meta-oauth.ts: the signed `state`, the login dialog URL, and the callback (code -> short-lived -> long-lived token).
- src/services/app-settings.ts: the Meta App ID and encrypted App Secret an admin saves in Settings (`AppSetting` row).
- frontend: `MetaConnectionCard` and the app credentials form in Settings, and the Meta ad account picker in Client Accounts.
- src/services/meta-ads.ts: the stub fixtures, still used by mock mode and the `metaAdsInsights` query.

## Connecting Meta (once)

1. On the server, set `CREDENTIAL_ENCRYPTION_KEY` (`openssl rand -base64 32`), `API_PUBLIC_URL` and
   `FRONTEND_ORIGIN` (see RUN.md). The redirect URI is `<API_PUBLIC_URL>/meta/callback`.
2. In Meta Business Settings for the agency's Business portfolio, make sure each client has shared
   its ad account with the agency (partner access).
3. At developers.facebook.com, create an app of type Business and connect it to that portfolio.
   Add Facebook Login and paste the redirect URI from Settings into Valid OAuth Redirect URIs.
4. As an admin, open Settings, enter the App ID and App Secret and click Save. The secret is write-only.
5. Click "Connect with Facebook" and approve the dialog. Settings then shows the connected account,
   how many ad accounts it can read, and when the token expires. Within 7 days of expiry it asks for
   a reconnect, which issues a fresh 60-day token.

Alternative for an agency that already has a Business system user (no expiry):

1. In Business Settings > Users > System users, add a system user. Assign it the client ad accounts
   with view-only access (view performance), and assign it the app.
2. Generate a token for the system user with only the `ads_read` permission and no expiry.
   Keep it out of chat, tickets and shell history.
3. In Settings, open "Advanced: paste a system user token", paste it and click Use token.

## Linking a client (per client)

1. Open Client Accounts, pick the client, click "+ Add Integration" and choose Meta Ads.
2. Choose the ad account from the dropdown. Accounts linked to another client are disabled. If an
   account is missing, the system user has not been assigned it (step 4 above).
3. Click Save. Linking the account starts its first sync of the last 30 closed days in the
   background. Saving a new organization token does the same for every account it links.

The "Sync last 30 days" button on the card runs a sync by hand through `syncMetaInsights(integrationId, isMock: false)`. `isMock`
defaults to `true` so the prototype screens keep working on stub data.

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

Purchases can be credited to a day for up to 7 days after a click. Each sync re-pulls the last 30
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
