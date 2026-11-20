# Business Health formulas, defaults, and cost coverage

Decision record for [#71](https://github.com/tonesdev/channel-sync/issues/71), part of [#70](https://github.com/tonesdev/channel-sync/issues/70). It combines the first slice in [PR #130](https://github.com/tonesdev/channel-sync/pull/130) with the final decisions D1–D9. The worked examples use realistic inputs and match the [typed fixtures](../backend/src/services/business-health-fixtures.ts) for [#76](https://github.com/tonesdev/channel-sync/issues/76) and the report validation in [#80](https://github.com/tonesdev/channel-sync/issues/80).

## Stock runway

Use live Shopify inventory and units sold by order day over the trailing 30 **complete** client reporting days, with the trailing 7-day rate shown alongside it. Keep out-of-stock days in both denominators because historical inventory is unavailable. Today and the selected profit date range are independent inputs to the read. Refunds leave the original units sold unchanged under D2.

- `velocity30 = units30 / 30` and `velocity7 = units7 / 7`.
- `daysLeft = max(available, 0) / velocity30` when inventory is tracked and the 30-day rate is positive. Otherwise days left and the projected date are null.
- `stockOutDate = today + floor(daysLeft)` in reporting calendar days. An unrepresentable year (beyond 9999) yields null.
- Lead time takes the variant override, then the client default, then 14 days. `belowLeadTime = daysLeft < leadTimeDays` when days left is known. A missing forecast yields false.

All three cases use today = `2026-04-03`.

| Fixture | Available | Units in 30 / 7 days | Variant / client lead time | Daily velocity 30 / 7 | Days left | Stock-out date | Applied lead time | Below lead time |
| --- | ---: | ---: | --- | ---: | ---: | --- | ---: | --- |
| `sellingVariant` | 21 | 60 / 21 | null / null | 2 / 3 | 10.5 | 2026-04-13 | 14 | true |
| `noRecentSales` | 21 | 0 / 0 | null / 10 | 0 / 0 | null | null | 10 | false |
| `untrackedInventory` | null | 60 / 21 | 7 / 10 | 2 / 3 | null | null | 7 | false |

## Profit per order

For each day, start with Shopify merchandise line totals after allocated discounts. Exclude tax, customer-paid shipping, gift cards, test orders, and cancelled orders. Subtract merchandise refunds processed that day to get net merchandise sales. Count each non-test, non-cancelled order with positive merchandise once, and count its sold units on its order day.

**D2 changes PR #130.** The first slice used retained quantities and merchandise totals on the original order day and left standalone refunds out. Store refunds as dated rows and recognize them on their own processed reporting day, even when the original order falls outside the selected range. Use this rule for both profit per order and break-even, including when the refund is in a later period.

- A line refund subtracts the discounted merchandise subtotal excluding tax and reverses `refunded units × resolved unit cost` (stored, else fallback) as COGS on the refund day. Orders and units sold stay on the order day.
- A standalone money refund (including a merchandise order adjustment) subtracts its merchandise amount. Shipping and tax refunds are excluded, and COGS is unchanged.
- COGS on a sale is `units × resolved unit cost`. See **Cost coverage** for cost precedence.
- An effective-dated flat expense is charged once per counted order using the order day. Refunds leave it unchanged. A percentage expense is `daily net merchandise sales × percentage / 100` using the refund-adjusted sales of its effective day. Net-negative days can create a percentage expense credit. Expense start and end dates are inclusive. Within the active period, replacing a row closes it the day before the successor starts. An earlier explicit end retains its gap.

Compute each row in this order for each client day and sum each row across the range. Per-order averages for all rows through contribution after ads are `period row total / period order count`. All averages are null when the order count is zero. A window with no activity has `"0.00"` totals.

| Row | Formula |
| --- | --- |
| Net merchandise sales | Eligible discounted line totals − line refunds − standalone merchandise refunds |
| COGS | Sale COGS − line-refund COGS reversals |
| Shipping and fulfilment | Active expenses in this category |
| Payment fees | Active expenses in this category |
| Other expenses | Active per-order and percentage expenses in this category |
| Contribution before ads | Net merchandise sales − COGS − shipping and fulfilment − payment fees − other expenses |
| Meta spend | Sum of stored spend for the day |
| Contribution after ads | Contribution before ads − Meta spend |
| Fixed costs | Sum of active monthly costs prorated to the day |
| Net profit | Contribution after ads − fixed costs |

**Worked example (`partialMonthWithRefunds`).** The range is April 1–2, 2026 in `America/Denver`, in USD. Below are the profit inputs. A dash indicates a field that does not apply.

| Reporting day | Activity | Units | Merchandise amount | Unit cost on sale or reversal |
| --- | --- | ---: | ---: | --- |
| 2026-03-31 | Guest buys a white mug before the range | 1 | 50.00 | 20.00 stored |
| 2026-04-01 | New customer buys a white mug | 1 | 40.00 | 15.00 stored |
| 2026-04-01 | Same order, blue mug | 1 | 40.00 | 15.00 fallback |
| 2026-04-01 | Same order, pouch | 1 | 20.00 | Unknown, 0.00 COGS |
| 2026-04-02 | Guest buys white mugs | 2 | 100.00 | 20.00 stored |
| 2026-04-02 | Line refund for the March guest order | 1 | −50.00 | 20.00 reversed |
| 2026-04-02 | Standalone refund on the April 1 order | — | −10.00 | No reversal |

| Active expense | Input |
| --- | ---: |
| Shipping and fulfilment per order | 10.00 |
| Payment fees on daily net merchandise sales | 5% |
| Other expense per order | 6.50 |
| Monthly fixed costs | 300.00 |

| Row | 2026-04-01 | 2026-04-02 | Period total | Per order |
| --- | ---: | ---: | ---: | ---: |
| Order count | 1 | 1 | 2 | — |
| Net merchandise sales | 100.00 | 40.00 | 140.00 | 70.00 |
| COGS | 30.00 | 20.00 | 50.00 | 25.00 |
| Shipping and fulfilment | 10.00 | 10.00 | 20.00 | 10.00 |
| Payment fees | 5.00 | 2.00 | 7.00 | 3.50 |
| Other expenses | 6.50 | 6.50 | 13.00 | 6.50 |
| Contribution before ads | 48.50 | 1.50 | 50.00 | 25.00 |
| Meta spend | 15.00 | 10.00 | 25.00 | 12.50 |
| Contribution after ads | 33.50 | −8.50 | 25.00 | 12.50 |
| Fixed costs | 10.00 | 10.00 | 20.00 | null |
| Net profit | 23.50 | −18.50 | 5.00 | null |

The product breakdown aggregates Shopify variants to their product and reports units sold, net sales, COGS, contribution before ads, and coverage. Allocate each flat order expense to products by `product merchandise sales on the order / total merchandise sales on the order`. Apply the day's percentage rates to each product's signed merchandise amount. A line refund follows its product. Keep any standalone amount without a product, and the associated percentage expense adjustment, in the period totals. Ads have no product attribution.

| Product | Units sold | Net sales | COGS | Contribution before ads | Cost coverage |
| --- | ---: | ---: | ---: | ---: | ---: |
| Mug (both variants) | 4 | 130.00 | 50.00 | 43.80 | 100% |
| Pouch | 1 | 20.00 | 0.00 | 15.70 | 0% |
| Unallocated standalone refund | — | −10.00 | — | −9.50 | — |

## Fixed costs

Show monthly fixed costs and net profit as period totals with null per-order averages. For each fixed expense and overlapping calendar month, prorate `monthly amount × active days in the selected range / calendar days in month`, then sum. Daily fixed cost is `monthly amount / calendar days in that day’s month` when the expense is active. In `partialMonthWithRefunds`, the two selected April dates contribute `300.00 × 2 / 30 = 20.00`, or `10.00` per day. Fixed costs enter net profit after ads.

## Ad spend

Sum stored Meta spend across the selected complete client reporting days. Match closed Meta account-day labels to the same client-timezone date. Stored daily account totals cannot be split across timezones. Ad spend is a day-level expense without order or product attribution. Divide the range spend by the range order count for the per-order average.

In `partialMonthWithRefunds`, spend of `15.00` and `10.00` sums to `25.00`. Dividing by the two orders yields `12.50` per order.

## Break-even ROAS

`breakEvenRoas = net merchandise sales / contribution before ads` when both amounts are positive. Zero or negative sales or contribution returns null with `notReachable = true`. Fixed costs and Meta spend are outside this contribution denominator. Use the same refund dates, COGS, and variable expenses as profit per order.

`actualMetaRoas = Meta-attributed purchase value / Meta spend` over the same selected day labels when complete, single-currency Meta data and positive spend are present. The example has attributed purchase values of `50.00` and `25.00`. Meta ROAS can stand on its own when Shopify history is unavailable. The comparison requires ready Shopify margin and complete, compatible Meta data.

| Fixture | Net sales | Contribution before ads | Break-even ROAS | Unreachable | Actual Meta ROAS |
| --- | ---: | ---: | ---: | --- | ---: |
| `partialMonthWithRefunds` | 140.00 | 50.00 | 2.8× | false | 3× |
| `zeroMargin` (50.00 sales and 50.00 COGS) | 50.00 | 0.00 | null | true | null |
| `negativeMargin` (50.00 sales and 60.00 COGS) | 50.00 | −10.00 | null | true | null |
| `emptyRange` (zero orders) | 0.00 | 0.00 | null | true | null |

## Max affordable CAC and actual new-customer CAC

A new customer is a Shopify customer ID whose first non-test, non-cancelled order across all stored history falls on the reporting day. Count each customer once. Exclude orders with no customer ID from customer counts and report how many guest orders in the range were excluded. Guest sales still contribute to order and profit metrics.

- **Actual new-customer CAC (Meta-only)** is `Meta spend in range / new customers in range`. With zero new customers the result is null.
- **Max affordable CAC** defaults to a 90-day payback window `W`. Allowed values are 30, 60, 90, 180, and 365 days. Let the cohort cutoff be `range.to − W` calendar days. Use the 365 reporting days ending on that cutoff, inclusive. A new customer whose first order is in that interval is a candidate.
- For each candidate, sum contribution before ads from their orders dated in `[firstOrderDay, firstOrderDay + W)`. Apply the profit rules, including refunds on their own processed days within that window for those orders. Average the customer contributions: `maxAffordableCac = sum of customer contributions / cohortSize`.
- With fewer than 30 candidates, or when shop history is shorter than `W`, use the mean first-order contribution before ads of new customers whose first order is in the selected range. Set `isFirstOrderFloor = true` and return the count actually used. With zero customers for the chosen mean, the value is null.
- Both CAC values require complete order history. Complete means `read_all_orders` was granted and the backfill finished, or the oldest Shopify order is within stored history. Otherwise both CAC values are null with reason `history_unavailable`.

| Fixture | Worked max affordable CAC | Cohort size used | First-order floor |
| --- | --- | ---: | --- |
| `matureCohort` | 30 customers first order on 2026-01-01. Each earns 60.00 − 20.00 on that order, then 50.00 − 20.00 on 2026-02-01, less a 10.00 standalone refund on 2026-02-02. Mean = 60.00. A returning customer's 2026-04-01 order is at the exclusive end of the window. | 30 | false |
| `partialMonthWithRefunds` | One mature candidate is below the minimum. The one new customer in range has first-order contribution of 48.50 less 9.50 for the standalone refund net of its percentage expense credit. Mean = 39.00. | 1 | true |
| `youngStore` | History starts on the selected day (2026-04-01), less than 90 days old. First-order contribution = 60.00 − 20.00 = 40.00. | 1 | true |
| `historyUnavailable` | Only recent orders are stored. Max affordable CAC is null (`history_unavailable`). | null | null |
| `emptyRange` | No new customers for the first-order floor. Max affordable CAC is null. | 0 | true |

| Fixture | Meta spend | New customers | Guest orders excluded | Actual new-customer CAC |
| --- | ---: | ---: | ---: | --- |
| `partialMonthWithRefunds` | 25.00 | 1 | 1 | 25.00 |
| `matureCohort` | 12.00 | 1 | 0 | 12.00 |
| `youngStore` | 12.00 | 1 | 0 | 12.00 |
| `historyUnavailable` | 12.00 | null | 0 | null (`history_unavailable`) |
| `emptyRange` | 0.00 | 0 | 0 | null |

## Cost coverage

Snapshot the variant's Shopify `InventoryItem.unitCost` when a line is first stored. Record the source alongside the cost.

| Cost source | When to use it |
| --- | --- |
| `shopify_at_sync` | Shopify supplies a unit cost and the order was processed no more than two days before the sync that first saved the line. It approximates cost at sale. |
| `shopify_backfill` | Shopify supplies a unit cost when backfilling an older order. This applies the current cost to history, so it's approximate and counts as known. |
| `none` | Shopify provides no cost. Store null. |

Freeze non-null snapshots on subsequent syncs. Fill a null snapshot only while the order is still at most two days old. At read time, a null sale cost falls back to the variant's ProductSetting fallback cost. When both are missing, use zero COGS and mark the result `isEstimate`. A known zero cost counts as covered.

`costCoverage (%) = 100 × positive net line sales with known cost / all positive net line sales`. Group line sales and linked refunds by line and reporting day for this calculation, so only positive amounts add weight. A refund on a later day cannot remove coverage weight from the earlier sale. A coverage below 100% is an estimate. A missing cost on retained units also makes the result an estimate even if those units carry no positive sales weight. With no positive sales, coverage is null.

| Fixture | Positive line sales | Positive line sales with a known cost | Cost coverage | Estimate |
| --- | ---: | ---: | ---: | --- |
| `partialMonthWithRefunds` | 200.00 | 180.00 | 90% | true |
| `emptyRange` | 0.00 | 0.00 | null | false |

The pouch has no stored or fallback cost. Its 20.00 sale contributes to the denominator and carries 0.00 COGS. The blue mug's 15.00 fallback covers its 40.00 sale.

## Defaults

Leave payment fees blank. Apply payment fees only from entered effective-dated expenses. The runway lead-time default is 14 days and the payback default is 90 days.

The first slice enables Business Health alerts by default and uses 30 closed reporting days. The scheduled break-even check uses days closed in the client timezone and in all enabled Meta account timezones and requires fresh spend and purchase value for each day and a successful Shopify margin read. Failed or incomplete inputs leave existing alerts open. A crossing opens one warning per variant for runway or per client for break-even, and recovery resolves it.

## Currency and reporting days

Use one currency per client, consistent with `clientTrends`, and no FX conversion. Withhold margin on mixed Shopify currencies and withhold cross-currency Meta comparisons. Use decimal strings for money. The current service aggregates with decimal arithmetic before division, emits ratios as decimal strings, and rounds the fixed-expense range total to up to four decimal places. The example money strings are presented to the cent. Sum unrounded values before rounding or displaying a period total. Runway uses numeric unit rates and floors only the days added to the projected date.

Ranges and effective dates use client-timezone YYYY-MM-DD labels with inclusive bounds, and sales and Meta use completed days. Convert provider event timestamps at local day boundaries, including DST transitions. Runway uses its own trailing closed days.

## Shopify order access

Request `read_all_orders` in the Shopify authorize URL only when `SHOPIFY_REQUEST_ALL_ORDERS` is on. The flag defaults off while scope approval is pending. Keep the scope optional in the missing-scope check. Its absence never fails install or sync. Stores without it sync the approximately 60 days Shopify permits and expose a “re-approve for full history” state. Beyond available Shopify history, flag the range margin as unavailable. Runway and standalone Meta ROAS remain available when their inputs are present. A recent range can still support margin while CAC returns `history_unavailable`.

## Open notes

- D8 gives zero totals for zero orders, while D2–D4 allow refunds, ad spend, and fixed costs on days without orders. The zero totals in `emptyRange` apply when those inputs are absent. Keep any dated activity in its totals and leave averages null, including in refund-only ranges.
- A refund reverses COGS at the same resolved unit cost as the sale: the stored cost, else the ProductSetting fallback. A refunded line with neither reverses zero COGS.
- Product attribution for standalone refunds is unspecified. The example leaves a standalone refund and its percentage expense adjustment unallocated when the refund identifies no product. Coverage uses positive line/day merchandise and gives standalone adjustments no coverage weight.
- The first-order floor includes refunds on those orders processed inside the selected range. When full history is present and the floor is used with no new customers, it has cohort size zero and returns a null value. A valid historical cohort can still produce max affordable CAC when the selected range has zero new customers.
