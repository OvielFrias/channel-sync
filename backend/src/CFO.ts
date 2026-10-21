export interface CFOEndpointResult {
  error?: string;
  detail?: string;
  clientId?: string;
  status?: string;
  [key: string]: unknown;
}

/**
 * Phase 1: All endpoints return "not implemented yet" error JSON.
 * Actual computation logic will be added in later phases.
 * All endpoints are read-only (no mutations).
 */

/**
 * 1. computeStockRunway - trailing 30-day velocity with 7-day snapshot,
 *    out-of-stock exclusion, 14-day reorder lead time
 */
export function computeStockRunway(clientId: string, from: string, to: string): CFOEndpointResult {
  return {
    error: 'Endpoint not implemented yet',
    detail: 'CFO computation endpoint - placeholder for Phase 1: computeStockRunway',
    clientId,
    status: 'not_implemented',
  };
}

/**
 * 2. computeProfitPerOrder - exact subtraction order:
 *    gross revenue → refunds (period issued) → shipping to customer (excluded) → per-order → percent-of-revenue → COGS
 */
export function computeProfitPerOrder(clientId: string, from: string, to: string): CFOEndpointResult {
  return {
    error: 'Endpoint not implemented yet',
    detail: 'CFO computation endpoint - placeholder for Phase 1: computeProfitPerOrder',
    clientId,
    status: 'not_implemented',
  };
}

/**
 * 3. computeFixedCosts - monthly fixed expenses prorated for partial-month date ranges
 */
export function computeFixedCosts(clientId: string, from: string, to: string): CFOEndpointResult {
  return {
    error: 'Endpoint not implemented yet',
    detail: 'CFO computation endpoint - placeholder for Phase 1: computeFixedCosts',
    clientId,
    status: 'not_implemented',
  };
}

/**
 * 4. computeAdSpend - matched to orders by calendar day in client's timezone
 */
export function computeAdSpend(clientId: string, from: string, to: string): CFOEndpointResult {
  return {
    error: 'Endpoint not implemented yet',
    detail: 'CFO computation endpoint - placeholder for Phase 1: computeAdSpend',
    clientId,
    status: 'not_implemented',
  };
}

/**
 * 5. computeBreakEvenRoAS - formula: 1 / contribution_margin;
 *    shows "—" when contribution margin is zero or negative
 */
export function computeBreakEvenRoAS(clientId: string, from: string, to: string): CFOEndpointResult {
  return {
    error: 'Endpoint not implemented yet',
    detail: 'CFO computation endpoint - placeholder for Phase 1: computeBreakEvenRoAS',
    clientId,
    status: 'not_implemented',
  };
}

/**
 * 6. computeMaxAffordableCAC - default payback window 90 days,
 *    minimum cohort size 20, new customer definition
 */
export function computeMaxAffordableCAC(clientId: string, from: string, to: string): CFOEndpointResult {
  return {
    error: 'Endpoint not implemented yet',
    detail: 'CFO computation endpoint - placeholder for Phase 1: computeMaxAffordableCAC',
    clientId,
    status: 'not_implemented',
  };
}

/**
 * 7. computeCostCoverage - share of net sales with known unit cost;
 *    "estimate" label below 60% threshold
 */
export function computeCostCoverage(clientId: string, from: string, to: string): CFOEndpointResult {
  return {
    error: 'Endpoint not implemented yet',
    detail: 'CFO computation endpoint - placeholder for Phase 1: computeCostCoverage',
    clientId,
    status: 'not_implemented',
  };
}

/**
 * 8. computePaymentFees - default 2.9% + $0.30 per order, pre-filled
 */
export function computePaymentFees(clientId: string): CFOEndpointResult {
  return {
    error: 'Endpoint not implemented yet',
    detail: 'CFO computation endpoint - placeholder for Phase 1: computePaymentFees',
    clientId,
    status: 'not_implemented',
  };
}

/**
 * 9. getClientCurrency - one currency per client, matching clientTrends rule
 */
export function getClientCurrency(clientId: string): CFOEndpointResult {
  return {
    error: 'Endpoint not implemented yet',
    detail: 'CFO computation endpoint - placeholder for Phase 1: getClientCurrency',
    clientId,
    status: 'not_implemented',
  };
}