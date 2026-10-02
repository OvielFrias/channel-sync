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

    shopifyOrders query      -> live read from Shopify
    syncShopifyOrders (admin) -> fetch orders -> shopifyOrderBatch -> importMetrics -> metrics query

Files:
- src/services/shopify-oauth.ts: store registration, authorize URL, callback HMAC check, token exchange.
- src/shopify-oauth-server.ts: the two HTTP routes. It runs on its own port because
  Apollo's standalone server cannot serve redirects, and it starts only when
  SHOPIFY_OAUTH_PUBLIC_URL is set.
- src/services/shopify-orders.ts: one page of orders from the GraphQL Admin API.
- src/services/shopify-metric-mapping.ts: orders to event-grain metrics.
- src/shopify-resolvers.ts: shopifyOrders and syncShopifyOrders.
- src/services/secret-box.ts: AES-256-GCM encryption for the app secret and access token.

## Connecting a store

1. In `.env`, set `CREDENTIAL_ENCRYPTION_KEY` (`openssl rand -base64 32`) and
   `SHOPIFY_OAUTH_PUBLIC_URL`. Locally, that URL is an HTTPS tunnel to port 4001,
   for example `cloudflared tunnel --url http://localhost:4001`.
2. In the Shopify Dev Dashboard, create an app for the store:
   - App URL: `<SHOPIFY_OAUTH_PUBLIC_URL>/shopify/install`
   - Redirect URL: `<SHOPIFY_OAUTH_PUBLIC_URL>/shopify/callback`
   - Access scopes: `read_orders`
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
