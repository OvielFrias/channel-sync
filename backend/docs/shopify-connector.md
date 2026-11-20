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

    install link -> /shopify/install -> Shopify permission screen
      -> /shopify/callback -> token saved (encrypted) on ShopifyCredential
      -> first sync of the last 30 days starts in the background

    shopifyOrders query      -> live read from Shopify
    syncShopifyOrders (admin) -> fetch orders -> shopifyOrderBatch -> importMetrics -> metrics query
    syncShopifyDailyMetrics (admin) -> ShopifyQL closed days + refunds -> importMetrics
    shopifyDailyStats query   -> stored daily rows, with AOV and CVR calculated on read

Files:
- src/services/shopify-oauth.ts: store registration, authorize URL, callback HMAC check, token exchange.
- src/shopify-oauth-server.ts: the two HTTP routes. It runs on its own port because
  Apollo's standalone server cannot serve redirects, and it starts only when
  SHOPIFY_OAUTH_PUBLIC_URL is set.
- src/services/shopify-orders.ts: one page of orders from the GraphQL Admin API.
- src/services/shopify-metric-mapping.ts: orders to event-grain metrics.
- src/services/shopify-daily.ts: ShopifyQL daily totals and refunds, and the store-day arithmetic.
- src/shopify-resolvers.ts: shopifyOrders and syncShopifyOrders.
- src/services/secret-box.ts: AES-256-GCM encryption for the app secret and access token.

## Connecting a store

1. In `.env`, set `CREDENTIAL_ENCRYPTION_KEY` (`openssl rand -base64 32`) and
   `SHOPIFY_OAUTH_PUBLIC_URL`. Locally, that URL is an HTTPS tunnel to port 4001,
   for example `cloudflared tunnel --url http://localhost:4001`.
2. In the Shopify Dev Dashboard, create an app for the store:
   - App URL: `<SHOPIFY_OAUTH_PUBLIC_URL>/shopify/install`
   - Redirect URL: `<SHOPIFY_OAUTH_PUBLIC_URL>/shopify/callback`
   - Access scopes: `read_orders,read_products,read_inventory,read_reports` (stores connected before #18 must reinstall to grant the new ones)
   - Distribution: custom, for the store's `.myshopify.com` domain
3. Create the client in our app (createClient), then register the store. Two
   different "client IDs" are involved: `<our-client-id>` is our Client record (the
   agency customer), and `<shopify-app-client-id>` plus the secret come from the
   Dev Dashboard app's Settings > Credentials. The secret comes from the
   environment so it stays out of shell history and GraphQL:

       SHOPIFY_CLIENT_SECRET=<shopify-app-secret> npm run shopify:register -- \
         <our-client-id> my-store.myshopify.com America/Denver <shopify-app-client-id>

4. Send the merchant the install link the script prints (or the custom
   distribution link from the Dev Dashboard). After they approve, the callback
   page says "Connected".

   A store's admin address (`admin.shopify.com/store/<handle>`) can differ from
   its permanent `.myshopify.com` domain, and Shopify signs installs with the
   permanent one. A store registered as `<handle>.myshopify.com` that is still
   waiting for its install is moved to the permanent domain when Shopify's signed
   launch names that handle in `host` and the store's own app secret validates the
   signature. Stores on the shared platform app are only matched by domain.
5. Query live orders:

       query { shopifyOrders(integrationId: "<id>", first: 10) { name createdAt totalPrice currency } }

6. As an admin, import the last N days (max 60) into metrics:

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

## Stored order history

The scheduled sync imports Shopify orders, merchandise lines, and dated refunds after
daily totals. It stores the shop-currency amounts as decimal text. It starts with
the history Shopify exposes and then refreshes orders updated since the last
successful sync, with two days of overlap.

Shopify's current inventory unit cost is a snapshot. Costs on orders stored within
two days of processing approximate the cost at sale (`shopify_at_sync`).
Costs captured on older orders use the cost available during the import
(`shopify_backfill`) and are an approximation for historical reporting. Once
captured, a cost stays frozen. Missing cost is stored as null (`none`) and can
be filled on a later sync only while the order is within two days of processing.

When the app has Shopify approval for `read_all_orders`, set
`SHOPIFY_REQUEST_ALL_ORDERS=true` and have the merchant reopen the install link.
The next sync backfills the full history after Shopify grants the scope.
`Integration.shopifyOrderSync` reports scope, re-approval, and backfill status
to users with access to the client.
