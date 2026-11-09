# Low-stock alerts (issue #23)

Inventory is read live from Shopify and is **never stored** (the September 28
decision). What is stored is the alert that a stock level crossed a threshold
and, later, the moment it recovered. Everything else about a low-stock alert
lives in the shared notification tables, per decision #49.

## How it fits together

    StockAlertRule (per client, optional per product/variant)
      -> scheduled check (sync-scheduler, after the metric syncs)
      -> Shopify inventory pages, live
      -> Notification (one open alert per variant, resolvedAt when restocked)

    stockAlerts query      -> open alerts for dashboard cards
    stockAlertRules query  -> the thresholds the caller may see
    upsert/deleteStockAlertRule -> managers of the client's organization only
    runStockAlertCheck     -> the same check, on demand

Files:
- `src/services/stock-alerts.ts`: the check. Reads inventory, applies rules, opens,
  refreshes and resolves alerts.
- `src/stock-alert-resolvers.ts`: GraphQL reads and rule mutations.
- `src/sync-scheduler.ts`: calls the check once per scheduled run.
- `src/services/shopify-inventory.ts`: the live inventory pages it reads.

## The Alert/Notification boundary (decision #49)

`Notification` is the one durable record of a threshold event for a client, and
`NotificationReceipt` is the per-user read/dismiss state. A low-stock alert is a
`Notification` with `metricType: "inventory"` and `metricKey: "stock_units"`; it
adds no parallel table. `subjectKey` names the variant the alert is about, and
`resolvedAt` is set when the condition stops holding.

`StockAlertRule` is configuration only, like the agency-wide `AlertRules`
thresholds. It is not an event and is never read by metric imports.

## Crossing, deduplication and recovery

- A variant is low when it is tracked, its quantity is known, and the quantity is
  **strictly below** its threshold. Equal to the threshold is not low.
- The threshold that governs a variant is, most specific first: a rule keyed by its
  variant id, a rule keyed by its product id, then the client-wide rule (key `""`).
  With no rule at all, a variant is never low.
- The first crossing opens one alert with `dedupeKey` `low_stock:<variantId>`.
  A second check that finds the same variant still low updates that alert's
  quantity, threshold and message, and never adds another row.
- Restocking (quantity back at or above the threshold), untracking the variant,
  or a rule disappearing resolves the alert by setting `resolvedAt`. It is kept as
  history rather than deleted.
- A later crossing is a new alert with `low_stock:<variantId>#2`, `#3`, and so on,
  so every crossing stays auditable and the per-client unique key is never reused.
- A store that cannot be read is skipped entirely: its alerts are left open rather
  than resolved on missing data, and the run reports the failure.

## Authorization

Reads use the same `clientScope` as metrics, notes and notifications: managers of
the client's organization, plus analysts assigned to the client. Writes require
managing the client's organization (`managedClient`), matching decision #51: rules
are agency configuration, not per-user preference.

`runStockAlertCheck` runs the check on demand for the clients the caller manages, so a manager
of one organization never triggers reads of another agency's stores. The scheduled run covers
every client with a rule. The platform admin role alone is not a cross-organization grant.

## Presentation mode

`demoStockAlerts` and `demoStockAlertRules` in `frontend/src/lib/demoData.ts` keep
the sample build internally consistent: the one demo brand with an open alert also
shows that variant below its threshold on the inventory tab.
