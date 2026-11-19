# Email connectors: Klaviyo and Omnisend

Each client's Klaviyo or Omnisend account is connected with that account's own
private API key. There is no agency-wide email connection, so one client's key
can only ever read that client's account.

The nightly sync reads each connected account's email-attributed revenue and
orders: daily totals, and totals per campaign and per automation (Klaviyo calls
these flows). The client page shows them on its Email tab, which only appears for
clients with a Klaviyo or Omnisend account.

## Connecting an account

An OWNER or ADMIN of the client's organization opens Settings -> Connections ->
Connect platform, picks the client and Klaviyo or Omnisend, and pastes the key.

- Klaviyo: Settings -> API keys -> Create private API key, with Custom
  access: Read for Accounts, Campaigns, Flows, Lists, Metrics, Segments and
  Templates.
  Private keys start with `pk_`. A six-character public site ID is refused.
- Omnisend: Store settings -> API keys -> Create API key, with read access to
  brand details, campaigns, automations, segments, email templates and analytics.

Leave customer records off (Klaviyo Profiles, Omnisend Contacts). A plain
read-only key can also read every subscriber's email and phone number, and the
reports we plan to sync do not need them. Neither provider lets us read a
key's permissions back, so the dialog asks for these scopes and the server
cannot enforce them.

These scopes cover what was checked against live accounts on 2026-10-23:
Klaviyo campaign and flow values reports and the Placed Order metric
aggregates, and Omnisend `POST /api/analytics/reports` (limited to 55
requests per brand per day).

## What happens to the key

    connectEmailPlatform(clientId, platform, apiKey)
      -> organization OWNER/ADMIN check (no provider call for anyone else)
      -> provider check: Klaviyo GET /api/accounts, Omnisend GET /v5/brands/current
      -> Integration (account ID, timezone, currency from the provider)
         + EmailCredential (key encrypted with CREDENTIAL_ENCRYPTION_KEY)

- The key is sent only in a request header (`Authorization: Klaviyo-API-Key`
  or `X-API-KEY`), never in a URL, and error messages never repeat it.
- It is encrypted at rest by src/services/secret-box.ts. No GraphQL field
  returns it; `Integration.accountName` is the only thing shown back.
- An account already bound to another client cannot be taken over.
  Connecting the same account to the same client again replaces the key, which
  is how a key is rotated.
- If the provider reports a timezone that Intl does not recognize, the account
  falls back to UTC.
- Removing the integration deletes the stored key. Neither provider has an API
  to revoke a private key, so the removal dialog asks the user to delete it in
  Klaviyo or Omnisend as well.

## What is synced

src/sync-scheduler.ts runs at 02:00 UTC and once at startup. Connecting or
reconnecting an account also starts a first sync for just that account, in the
background, so the connect form does not wait for it. Syncs run one at a time,
and `SYNC_SCHEDULE=off` turns off both kinds. For every enabled
Klaviyo or Omnisend integration with a stored key it calls
`syncEmailReportsFor(integration, 365)` (src/services/email-reports.ts). Each
integration is tried on its own, so one failing account never stops the others.
The window is the last 365 closed days in the account timezone; today is never
included. Both providers cap reports at one year. Only the email channel is counted; SMS and push are left out.

Stored in `Metric` (metric keys `email_revenue`, money in the account currency,
and `email_orders`, a count; both scale 6). Campaign and automation window rows
also get `email_recipients`, `email_opens` (unique opens) and `email_clicks`
(unique clicks) when the provider reports them; a missing count is not stored,
rather than stored as 0. Rows synced before `email_opens` was added have no
opens until the next nightly sync:

| What | granularity | sourceKey | attributionKey |
|------|-------------|-----------|----------------|
| Daily total, all email | `day` | `day:YYYY-MM-DD` | `total` |
| One campaign, window total | `window` | `window:365d` | `campaign:<provider id>` |
| One automation or flow, window total | `window` | `window:365d` | `automation:<provider id>` |

Every day in the window gets a daily row; a day with no attributed orders is
stored as 0, because the report covered that day. Campaign and automation rows
are totals for the whole window (`periodStart` to `periodEnd`), not split by day.
Each run replaces them, and deletes the rows of campaigns or automations that
are no longer in the window, and any rows from an earlier window length. Re-running the same day changes nothing.

`EmailActivity` holds the name of each campaign and automation, keyed by
integration, kind (`campaign` or `automation`) and provider ID. Names are only
looked up for IDs that do not have one yet. Deleting the integration deletes its
metrics and names.

It also holds what the Email tab's tags and insights use:
- `sentAt` and `audiences` (list and segment names), campaigns only.
- `linkHandles`, `suggestedFormat` and `suggestedIntent`, read once from the
  email content (`contentCheckedAt` is set when it has been read). The rules are
  in src/services/email-style.ts: links to `/products/<handle>`, plain text when
  the email has no images, or up to three images around at least 60 words of
  copy (a letter with a hero image), and the intent from its wording.
- `contentHtml`, the content as read, shown in a sandboxed frame next to the
  tag editor and read on its own through `emailActivityContent`. A flow keeps
  all its messages, one after another. Omnisend's API has no rendered HTML, only
  JSON (sections > rows > columns > blocks), so the sync lays the blocks out as
  the email does: page width and colors, section and block styles, columns as
  table cells, and text, image, logo, button, product, video and custom HTML
  blocks. Image paths such as `/image/newsletter/<id>` are loaded from
  `https://app.omnisend.com`. Social icons, discount and order blocks are left
  out, and personalization tags such as `[[contact.first_name]]` show as written.

Migration `20261111000000_email_reread` clears `contentCheckedAt` once, so the
next sync reads every email again for the rebuilt Omnisend preview and the new
plain-text rule. Approved tags are not changed.
- `format`, `intent` and `productIds` (Shopify product GIDs), set by an
  organization OWNER or ADMIN through `tagEmailActivity`, which also sets
  `reviewedAt`. Syncs never change these. The product picker reads products
  live from the client's Shopify stores (`clientShopifyProducts`).

Content is read after the reports are stored. If reading fails (for example a
key without template access, or a long rate limit), the sync stops reading
content for that night and carries on the next night.

### Klaviyo

| Call | Purpose | Limit (per account) |
|------|---------|---------------------|
| `GET /api/metrics` (1 page, 200 per page) | Find the Placed Order metric ID; Shopify's if there are several | 10/s, 150/min |
| `POST /api/metric-aggregates` | Placed Order count and value per day, by `$attributed_channel`; the `email` row is the daily total | 3/s, 60/min |
| `POST /api/campaign-values-reports` | `conversions` and `conversion_value` per campaign message, email only, summed per campaign | 1/s, 2/min, 225/day |
| `POST /api/flow-values-reports` | The same per flow message with `flow_name`, summed per flow | 1/s, 2/min, 225/day |
| `GET /api/campaigns?filter=any(id,[...])&include=campaign-audiences,campaign-messages` | Name, earliest message send time and included list/segment IDs of campaigns not seen before, 50 IDs per call | 10/s, 150/min |
| `GET /api/lists` and `GET /api/segments` with `filter=any(id,[...])` | List and segment names, 10 IDs per call | 75/s, 750/min |
| `GET /api/campaign-messages/{id}/template`, `GET /api/flow-messages/{id}/template` | Template HTML of each message, once per email | 10/s, 150/min (campaign); 3/s, 60/min (flow) |

About 4 to 5 calls per account per night once every email has been read, 2 of
them against the 225/day report limit. The first sync after connecting (or
after this change) also reads one template per message, which can take a few
minutes for an account with many flows. Message IDs come from the values
reports' `campaign_message_id` and `flow_message_id` groupings. A 429 waits for `Retry-After` (up to 60 seconds) and retries, at most
twice per call. Revision header: `KLAVIYO_REVISION` in email-platforms.ts.

The daily totals count orders by the day they were placed. Campaign and flow
numbers come from Klaviyo's reports for the same window, so their sum can differ
slightly from the daily total (for example, orders attributed to a message sent
before the window).

### Omnisend

`POST /api/analytics/reports` with `attributedRevenue` and `attributedOrders` by
`timestamp` (day), and the same by `marketingActivityType` and
`marketingActivityID`, all filtered to `messageChannel` Email over a custom range
in the brand's UTC offset. Omnisend allows at most 60 days in a day-granularity
query and 4 queries per request, so the year of daily totals is split into seven
60-day queries and the 365-day window takes two requests. The brand limit is 10
per minute and 55 per day, so this uses 2 of 55 (more if a 429 is retried).
Startup runs also count, so each deploy uses two more.

Names come from `GET /api/campaigns/{id}` and `GET /api/automations/{id}` for
IDs not seen before. The campaign response also gives the send time
(`startedAt`, else `sendingSettings.scheduledAt`) and the included segment IDs,
named with `GET /api/segments/{id}`; no segment means all subscribers. Both give
`contentID`s, read once with `GET /api/email-content/{id}`. Omnisend content is
JSON blocks, not HTML, so they are laid out as HTML (see above) before the
style rules read them. The activities query also asks for `sent` and
`openedUnique` and `clickedUnique`. These use the general API limit, not the analytics one.
All Omnisend calls send `Authorization: Omnisend-API-Key <key>` and
`Omnisend-Version: 2026-03-15`.

Omnisend groups revenue by the day the message was sent, not the day the order
was placed, so the daily totals mean "revenue from emails sent that day".

### Verified against documentation, and what was not

Checked against the official docs on 2026-10-28 (Klaviyo developer reference,
revision 2026-10-15; Omnisend API reference 2026-03-15):
- Endpoints, request bodies, statistics and metric names, `group_by` and filter
  syntax, timeframe and date range rules, rate limits, and the response shapes
  of the values reports, metric aggregates, and Omnisend analytics reports.
- Omnisend's `Authorization: Omnisend-API-Key` header and `Omnisend-Version`.

Checked against the docs on 2026-11-04: Klaviyo campaign includes
(`definition.included`, `definition.send_options.send_time`), the message
template endpoints, list and segment names, and the `recipients` and
`clicks_unique` statistics; Omnisend `sent` and `clickedUnique`, and the
campaign, automation, segment and email-content responses.

Checked on 2026-11-11: Omnisend block fields against the
`PUT /api/email-content/{id}` schema, and the image host against a live
account. Image paths `/image/newsletter/<id>` from a real email load from
`https://app.omnisend.com` (a made-up ID returns a 1x1 placeholder GIF).

Checked against the docs on 2026-11-19, not yet run against a live account:
Klaviyo's `opens_unique` statistic in the campaign and flow values reports, and
Omnisend's `openedUnique` analytics metric (unique messages opened at least once).

Inferred, not shown in the docs, and not yet run against a live account:
- The values of Klaviyo's `$attributed_channel` grouping (assumed `email`,
  `sms`, ...). The sync fails rather than storing zeros if it sees a value it
  does not know and no `email` row.
- Pagination of Klaviyo values reports (`links.next` is followed if present).
- Klaviyo campaign names at `attributes.definition.name` for this revision.
- The shape of Omnisend's single campaign and automation responses (`name` at
  the top level).
- Revenue amounts are in the account currency stored on the integration.

Files:
- src/services/email-platforms.ts: provider checks and storage.
- src/email-resolvers.ts: the `connectEmailPlatform` mutation and the
  `clientEmailPerformance` query.
- src/services/email-reports.ts: the nightly reads and storage.
- tests/email-connections.test.ts: access, storage, rejection, takeover and removal.
- tests/email-reports.test.ts: parsing, 429s, failures, re-sync and the read query.

Use a Klaviyo test account or an Omnisend trial while developing. Do not use a
live client's key.
