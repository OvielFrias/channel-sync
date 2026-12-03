# Shopify privacy flow: live development store test

The privacy webhooks (`customers/data_request`, `customers/redact`, `shop/redact`) and the data request export are covered by automated tests against a stubbed Shopify. This checklist confirms them against a real Shopify **development store**. Only the teammate who holds the store and app credentials runs it. Nobody else needs the credentials: they send back the results table at the end.

Use a development store with test data only. Never run this against a client's live store.

## Before you start

- [ ] A ChannelSync deployment reachable over HTTPS at `SHOPIFY_OAUTH_PUBLIC_URL` (a staging deploy or a tunnel to a local backend), on the commit being tested. Note the commit: `git rev-parse --short HEAD`.
- [ ] The app's compliance webhooks point at `https://<public-url>/shopify/webhooks` (see RUN.md, section 6).
- [ ] The development store is connected under **Settings → Connections**, and a first sync has finished.
- [ ] The store has at least 2 test customers. Customer A has 2 orders and one of those orders has a refund. Customer B has 1 order.
- [ ] Backend logs are visible, so you can see webhook warnings such as `Ignoring ...`.

Record each result as pass or fail, plus anything surprising. For failures, add the log lines **with customer names, emails and tokens removed**.

## 1. Data request

1. In the store admin, open customer A and request their customer data. Shopify sends `customers/data_request` to the app.
2. [ ] Within a few minutes ChannelSync shows an open data request alert. The alert names no customer and no email.
3. [ ] As a manager, download the export. It lists customer A's 2 orders: lines, totals, the refund with its amount, and no names, emails or addresses.
4. [ ] It does **not** list customer B's order.
5. [ ] Mark the request sent using the downloaded file. The alert resolves.
6. [ ] Request customer A's data a second time. A second request appears. The first one does not reopen.
7. [ ] As a non-manager user (Analyst role), you can't download the export or mark it sent.

## 2. Refund links (after running the backfill)

1. Before running it, note one refund amount stored without its order. In the database, that is a `Metric` row with `metricKey = 'refund_amount'` and an empty `parentKey`, whose order has no refund details stored.
2. Run the backfill. On production Docker: `sh scripts/production.sh exec backend node dist/scripts/backfill-refund-links.js`. Locally: `npm run shopify:backfill-refund-links` in `backend/`. Note the counts it prints for the store.
3. [ ] The noted row now has `parentKey` set to its order. Request that customer's data: the refund amount is in the export if the order is stored, or the order is on the manager's review list if it is not.
4. [ ] Running it a second time reports 0 newly linked.
5. [ ] Note how many refunds the script reports as "still unlinked". Without `read_all_orders`, refunds on orders older than 60 days can stay unlinked. That is expected, but record the numbers.

## 3. Customer redaction

1. In the store admin, erase customer B's personal data. Shopify can take up to 10 days to send `customers/redact` (sooner if the customer has no recent orders), so this step may need a later check.
2. [ ] When it arrives, customer B's orders stay in reports (totals unchanged) but are no longer tied to the customer.
3. [ ] A data request for customer B, sent before the redaction, now exports no orders.
4. [ ] If an export downloaded before the redaction included what the redaction removed, it can no longer be marked sent. Download it again and mark the new file sent.

## 4. Uninstall and shop erasure

Do this last: it deletes the store's data in ChannelSync.

1. Uninstall the app from the development store.
2. [ ] The connection shows as disconnected. Data stays until `shop/redact`.
3. [ ] About 48 hours later Shopify sends `shop/redact`. The store's orders, metrics and data requests are gone from ChannelSync, and its data request alerts are deleted.
4. [ ] Reconnect the store. A fresh sync starts and old data does not come back from ChannelSync's own storage.

Optional, if time allows: uninstall, then reinstall within 48 hours. Shopify may not send `shop/redact` at all for a store that is installed again, so no delivery and no log line is a valid result. If one does arrive, the log should show `Ignoring a Shopify shop/redact: the store is installed again` and the new installation's data must be untouched. This is one of the known limitations (see `docs/shopify-installation-separation.md`); record exactly what happens.

## Results

| Step | Pass/Fail | Notes |
| --- | --- | --- |
| 1. Data request | | |
| 2. Refund links | | |
| 3. Customer redaction | | |
| 4. Uninstall and erasure | | |

Tested commit: ______  Date: ______  Tester: ______
