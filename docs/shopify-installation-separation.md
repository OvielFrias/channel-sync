# Separating Shopify data per installation

Status: proposal for team review. No code has changed yet.

The privacy webhook hardening left two accepted limitations. Both have the same root cause: all of a store's data is keyed by its `Integration`. Nothing records **which installation** of the app stored it, or which installation a webhook is about.

## How it works today

A store has one `Integration` and one `ShopifyCredential` (app secret, access token, `shopErasedAt`, `erasurePendingAt`). Orders, metrics, redaction markers, data requests and sync state are all keyed by `integrationId`. Refunds and lines inherit that through their order.

Webhooks are verified against **one** secret per store: the store's custom app secret, or the platform app secret (`shopifyWebhookSecret`, `backend/src/services/shopify-oauth.ts`, and `backend/src/shopify-oauth-server.ts`).

### Limitation 1: a late `shop/redact` after the store reconnects

1. Store installs (installation A) and syncs.
2. Store uninstalls. Shopify sends `shop/redact` about 48 hours later.
3. Before it arrives, the store installs again (installation B) on the same integration. B's token replaces A's.
4. A `shop/redact` for A arrives late: Shopify retried it, or sent it before the reinstall registered. The delivery id is not signed, so ChannelSync cannot tell which installation it is about:
   - **B's token is stored and Shopify accepts it.** The erasure is treated as stale and **skipped**. A's data stays.
   - **No token is stored**, or Shopify reports B's token revoked when the uninstall check runs. The erasure **applies to everything**, including B's data.

The common reinstall case is therefore "A's data is never erased". The rarer case is "B's data is erased too".

### Limitation 2: webhooks signed by a replaced custom app secret

1. Store uses a custom app (installation A, secret S1).
2. An admin saves a different secret S2 for the store. The token and pending flags are cleared, and S1 is discarded.
3. Shopify sends a privacy webhook for A, signed with S1.
4. It is verified against S2 only and gets **401**. Shopify retries, then gives up. The privacy request is **lost**, not misrouted.

## Proposal

### Data model

- Add a `ShopifyInstallation` table with:
  - a local id and the `integrationId`
  - the app identity (`clientId`)
  - the lifecycle (`active`, `uninstalled`, `erased`)
  - the token
  - `erasurePendingAt` and `erasedAt`
- `Integration` points to its current installation.
- Keep app secrets as **versions**, each tied to the installations it can verify. A retired secret is kept, encrypted, until its installations are erased or a retention limit passes.
- Add `installationId` to `ShopifyOrder`, `ShopifyOrderSync`, `ShopifyRedactedCustomer`, `ShopifyRedactedOrder`, `ShopifyDataRequest`, and Shopify `Metric` rows. Lines and refunds inherit it through the order.
- Sync jobs capture the installation id when they start, and re-check it before each write. Today this check compares tokens (`importMetrics`).

### Webhook verification

- Try every secret version for the shop. The secret that verifies the HMAC identifies which installations the webhook can be about.
- **One matching installation:** apply the webhook to that installation only.
- **Several possible installations** (same secret reused, or the shared platform app secret): do **not** default to the current installation. Record the delivery with minimal metadata and alert a manager to resolve it.

### Behaviour after the change

- A late `shop/redact` for A erases A's orders, metrics, sync state, markers, requests and alerts. It never touches B's rows, token, sync or lifecycle.
- A webhook signed with a retired secret reaches the installation that secret belongs to, instead of getting a 401.
- Data request exports and redactions are scoped to one installation, even if order ids overlap.

### Migration

1. Create one baseline installation per existing Shopify integration.
2. Assign all existing rows to it, and copy over the credential and lifecycle flags, including disconnected and erased states.
3. Keep delivery receipts, and move data request alert keys along with their requests.
4. Backfill before enforcing foreign keys and the new unique constraints.
5. Stop Shopify writers during cutover.
6. Verify on SQLite and libsql with a copy of production data.

Existing data may already mix several real installations. That history can't be recovered, so the baseline is a best effort.

## Slices, in order

0. **Interim, small: keep retired secrets for verification only.** When a store's secret is replaced, keep the old one, encrypted. Verify privacy webhooks against current and retired secrets. A webhook that only a retired secret verifies is recorded and raised as a privacy alert for a manager, instead of getting a 401. This removes the "request is lost" outcome of limitation 2 without any schema change to the data tables.
   - Tests: an old-secret delivery is accepted and alerted, not applied. A forged signature still gets 401. Retired secrets are deleted after the retention limit.
1. **Installation table and baseline migration.**
   - Tests: upgrading a populated database, disconnected and erased stores, non-Shopify metric uniqueness unchanged, delivery receipts survive.
2. **Scope storage and lifecycle by installation.**
   - Tests: the same order, refund, metric and request ids under A and B stay separate, exports are isolated, and a reconnect racing a sync, an erasure or an OAuth completion is handled.
3. **Route webhooks by secret version.**
   - Tests: an old-secret erasure of A while B is live, tokenless or revoked. Shared-secret ambiguity goes to manual review. Invalid HMAC, a payload for the wrong shop, a replay after removal, and an erasure followed by a stale sync write.

## Open questions

- Does Shopify send anything signed in a privacy webhook (beyond the shop) that identifies the installation, for deliveries under the shared platform secret?
- How do we tell a routine re-authorization (same installation) from an uninstall and reinstall when OAuth alone doesn't say?
- How long may retired secrets and unresolved deliveries be kept, and who resolves them before Shopify's privacy deadlines?
- If B's history sync re-imports orders that A's erasure removed, should an erasure suppress them across installations?
