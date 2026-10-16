# Shopify connector (issue #2)

Each client store gets its own Shopify app with custom distribution. Custom
distribution apps skip App Store review but can only be installed on one store
(or stores in one Plus organization), so we create one app per store. The
merchant installs it through a link, Shopify runs the OAuth authorization code
grant, and we store an offline access token for that store.

Shopify no longer lets anyone create apps directly in the store admin (since
January 2026). The client credentials grant (client ID and secret only, no
install) works only for stores in our own Shopify organization, so it does not
cover client stores.

## How it fits together

    setup guide (Clients > + Add Integration > Shopify Store)
      -> registerShopifyStore: app client ID + encrypted secret on ShopifyCredential
    install link -> /shopify/install -> Shopify permission screen
      -> /shopify/callback -> token saved (encrypted), store timezone and currency read
      -> browser sent to FRONTEND_ORIGIN/?shopify=connected (or ?shopify=error&reason=...)

    shopifyOrders query      -> live read from Shopify
    syncShopifyOrders (admin) -> fetch orders -> shopifyOrderBatch -> importMetrics -> metrics query
    syncShopifyDailyMetrics (admin) -> ShopifyQL closed days + refunds -> importMetrics
    shopifyDailyStats query   -> stored daily rows, with AOV and CVR calculated on read

Files:
- src/services/shopify-oauth.ts: store registration, domain normalization, setup status, authorize URL,
  callback HMAC check, token exchange.
- frontend/src/components/ShopifySetupWizard.tsx and frontend/src/lib/shopifySetup.ts: the in-app setup guide.
- src/oauth-server.ts: the Shopify and Meta HTTP routes. It runs on its own port because
  Apollo's standalone server cannot serve redirects, and it starts only when
  API_PUBLIC_URL (or the older SHOPIFY_OAUTH_PUBLIC_URL) is set.
- src/services/shopify-orders.ts: one page of orders from the GraphQL Admin API.
- src/services/shopify-metric-mapping.ts: orders to event-grain metrics.
- src/services/shopify-daily.ts: ShopifyQL daily totals and refunds, and the store-day arithmetic.
- src/shopify-resolvers.ts: shopifySetupValues, shopifyStoreSetup, registerShopifyStore, shopifyOrders and the syncs.
- src/services/secret-box.ts: AES-256-GCM encryption for the app secret and access token.

## Connecting a store

The server needs `CREDENTIAL_ENCRYPTION_KEY` (`openssl rand -base64 32`) and `API_PUBLIC_URL`
(formerly `SHOPIFY_OAUTH_PUBLIC_URL`, still accepted). Locally, that URL is an HTTPS tunnel to port
4001, for example `cloudflared tunnel --url http://localhost:4001`. Set `FRONTEND_ORIGIN` too, so the
callback sends the browser back to the web app instead of a plain text page.

### In the app (normal path)

An OWNER or ADMIN of the client's organization opens **Clients**, picks the client, and chooses
**+ Add Integration > Shopify Store > Start guided setup**. The guide has five steps:

1. **Store**: the store address. `my-store`, `my-store.myshopify.com`, `https://my-store.myshopify.com/`
   and `admin.shopify.com/store/my-store` all become `my-store.myshopify.com`.
2. **Create the app**: in the [Dev Dashboard](https://dev.shopify.com/dashboard), Apps > Create app
   (suggested name `ChannelSync – <client>`). On the Versions page, create a version with
   App URL `<API_PUBLIC_URL>/shopify/install`, Embed in Shopify admin off, the newest Webhooks API
   version, Scopes `read_orders,read_products,read_inventory,read_reports`, and Redirect URLs
   `<API_PUBLIC_URL>/shopify/callback`. Then Release. The guide shows each value with a copy button.
3. **Credentials**: the Client ID and Client secret from the app's Settings page. They are saved with
   `registerShopifyStore`. The store's timezone starts as the client's reporting timezone.
4. **Distribution & install**: Home > Distribution card > Select distribution method > Custom
   distribution (permanent), enter the store domain, Generate link, and open the link (staff with store
   access) or send it to the store owner. An app created in the store's own organization has no
   Distribution card; install it from its Installs card. Our own link,
   `<API_PUBLIC_URL>/shopify/install?shop=<store>`, starts the same install once the app is distributed.
5. **Connected**: the guide polls `shopifyStoreSetup` every few seconds. When the store is connected it
   offers **Sync last 30 days** (`syncShopifyDailyMetrics` then `syncShopifyOrders`).

Existing Shopify integrations show their setup status on the client card, with **Resume setup**.

`shopifyStoreSetup(clientId)` returns, per Shopify integration, `status`:

| status | meaning |
|---|---|
| `awaiting_credentials` | no app credentials saved (for example a store added with `createIntegration`) |
| `awaiting_install` | credentials saved, no access token yet (also after re-registering) |
| `missing_scopes` | installed, but the granted scopes lack one of ours |
| `connected` | installed with every scope |

To fix `missing_scopes`: create a new app version with all the scopes, Release it, and have the
merchant open the install link again to approve them.

Rules for `registerShopifyStore`:
- The caller must be OWNER or ADMIN of the client's organization. Each store's app belongs to that
  organization, so platform admin is not required.
- The client secret is write-only, the same as the Meta App Secret in Settings: it travels once over
  HTTPS in an authenticated GraphQL mutation, is encrypted with `secret-box.ts`, and is never returned
  or logged (the server does not log GraphQL variables).
- A store registered to a client in another organization is refused with a message that does not name
  that organization. A store on another client in the same organization is refused as well.
- Registering the same store again replaces the credentials and clears the token, so the merchant must
  install again.

After a successful install the callback reads `shop { ianaTimezone currencyCode }` and stores them on
the integration, but only while the integration has no metrics yet (changing the timezone later would
shift stored days). If that lookup fails, the install still succeeds and the error is logged.

If the merchant approves without every scope, the token and granted scopes are still stored so the guide
can show `missing_scopes`, and the browser returns with `?shopify=error&reason=missing_scopes`. Other
reasons are `state` (expired or different browser), `not_registered` and `install`.

### Operator CLI (still supported)

    SHOPIFY_CLIENT_SECRET=<shopify-app-secret> npm run shopify:register -- \
      <our-client-id> my-store.myshopify.com America/Denver <shopify-app-client-id>

`<our-client-id>` is our Client record; the Shopify client ID and secret come from the app's Settings
page. The secret comes from the environment so it stays out of shell history. It prints the install link.

### Using a connected store

Query live orders:

    query { shopifyOrders(integrationId: "<id>", first: 10) { name createdAt totalPrice currency } }

As an organization owner or admin, import the last N days (max 60) into metrics:

    mutation { syncShopifyOrders(integrationId: "<id>", days: 30) { ordersSynced metricsImported } }

Read them back with `metrics(metricKey: "order_revenue", granularity: "event", attributionKey: "none", currency: "USD", ...)`.

## Definitions to confirm

- order_revenue is Shopify's order total (totalPriceSet), which includes tax and shipping.
- discount_amount is totalDiscountsSet. order_count is 1 per order.
- All rows are event grain, keyed `order:<numeric id>`. Re-syncs update the same rows.
- Refunds are not imported yet. They will be `refund:<id>` events per the import contract.
- read_orders only reaches the last 60 days. Older history needs read_all_orders.
- Tokens are non-expiring offline tokens. Expiring tokens with refresh are a possible follow-up.

## Closed-day totals and refunds (issue #18)

`syncShopifyDailyMetrics(integrationId, days)` (admin, max 60 days) stores one row per store
day for the last `days` days that have **fully ended in the store's timezone**. Today is never
stored, because Shopify keeps changing it until midnight. Re-running replaces values and
changes nothing else. A day that Shopify restates is overwritten on the next sync.

| Stored metric | ShopifyQL column (`FROM sales`) | Shopify Analytics report line |
|---|---|---|
| `gross_sales` | `gross_sales` | Sales over time: Gross sales |
| `discounts` | `discounts` | Sales over time: Discounts |
| `returns` | `net_returns` | Sales over time: Returns |
| `net_sales` | `net_sales` | Sales over time: Net sales |
| `orders` | `orders` | Orders over time: Orders |
| `units_sold` | `net_items_sold` | Sales over time: Quantity (net items sold) |
| `sessions` | `sessions` (`FROM sessions`) | Sessions over time: Sessions |

- Money is in the store currency. `discounts` and `returns` are stored as positive amounts taken
  off sales, whichever sign ShopifyQL reports. `net_sales` is the only signed metric: a day with
  more refunds than sales stores a negative number, the same as Shopify Analytics shows.
- A value Shopify does not report (for example no session data for a day) is left out. It is
  not stored as zero.
- The daily metrics are their own series. The per-order `order_revenue`, `order_count` and
  `discount_amount` rows from `syncShopifyOrders` stay at event grain, because one series cannot
  mix grains.
- Refunds are imported as their own `refund_amount` events (`refund:<id>`, dated when the refund
  was made) for the same window. They are not folded into the day of the order they refund.
- AOV and CVR are never stored. `shopifyDailyStats(integrationId, from, to)` returns the stored
  rows for a date range and calculates `aov` = net sales ÷ orders and `cvr` = orders ÷ sessions
  (null when the divisor is missing or zero).

Limits and open checks:
- ShopifyQL needs `read_reports`. Column names come from the ShopifyQL `sales` schema, so a
  wrong name fails the whole sync with Shopify's parse error rather than storing partial data.
- Checked on the dev store (2026-10-01): gross sales, discounts, net sales, orders and sessions equal
  ShopifyQL's own values, and `aov` equals Shopify's `average_order_value` (net sales ÷ orders).
- `cvr` is orders ÷ sessions, as the issue defines it. Shopify's own `conversion_rate` is sessions that
  completed checkout ÷ sessions, so the two can differ on a day when one session places several orders.
  The two agreed on the day checked (10 ÷ 10), which cannot tell them apart.
- Refunds were not exercised against a live store, because the dev store had none in the window.
- Daily boundaries use the integration's `sourceTimezone`. It must be the store's own timezone.
