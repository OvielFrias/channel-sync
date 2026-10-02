interface KpiStripProps {
  totalSpend: number;
  totalRevenue: number;
  blendedRoas: number;
  attentionCount: number;
  totalClients: number;
}

function formatCurrency(n: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(n);
}

export function KpiStrip({
  totalSpend,
  totalRevenue,
  blendedRoas,
  attentionCount,
  totalClients,
}: KpiStripProps) {
  return (
    <section className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {/* Spend Card */}
      <div className="relative overflow-hidden rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0f1524] p-4 shadow-md">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#8b9cba]">
          Aggregate Ad Spend
        </div>
        <div className="mt-2 text-2xl font-extrabold tracking-tight text-white tabular-nums">
          {formatCurrency(totalSpend)}
        </div>
        <div className="mt-2 flex items-center gap-1.5 text-xs text-[#8b9cba]">
          <span className="font-semibold text-[#2fd48a]">↑ 8.4%</span>
          <span>across all active channels</span>
        </div>
        <div className="pointer-events-none absolute right-0 top-0 h-24 w-24 rounded-full bg-[#4f8cff]/10 blur-xl" />
      </div>

      {/* Revenue Card */}
      <div className="relative overflow-hidden rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0f1524] p-4 shadow-md">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#8b9cba]">
          Blended Store Revenue
        </div>
        <div className="mt-2 text-2xl font-extrabold tracking-tight text-white tabular-nums">
          {formatCurrency(totalRevenue)}
        </div>
        <div className="mt-2 flex items-center gap-1.5 text-xs text-[#8b9cba]">
          <span className="font-semibold text-[#2fd48a]">↑ 15.1%</span>
          <span>Shopify gross volume</span>
        </div>
        <div className="pointer-events-none absolute right-0 top-0 h-24 w-24 rounded-full bg-[#2fd48a]/10 blur-xl" />
      </div>

      {/* Blended ROAS Card */}
      <div className="relative overflow-hidden rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0f1524] p-4 shadow-md">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#8b9cba]">
          Blended ROAS
        </div>
        <div className="mt-2 text-2xl font-extrabold tracking-tight text-white tabular-nums">
          {blendedRoas.toFixed(2)}x
        </div>
        <div className="mt-2 flex items-center gap-1.5 text-xs text-[#8b9cba]">
          <span className={`font-semibold ${blendedRoas >= 2.5 ? 'text-[#2fd48a]' : 'text-[#ffb547]'}`}>
            {blendedRoas >= 2.5 ? '↑ Strong' : '↓ Moderate'}
          </span>
          <span>Target baseline: 2.50x</span>
        </div>
        <div className="pointer-events-none absolute right-0 top-0 h-24 w-24 rounded-full bg-[#a56bff]/10 blur-xl" />
      </div>

      {/* Attention Needed Card */}
      <div className="relative overflow-hidden rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0f1524] p-4 shadow-md">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#8b9cba]">
          Clients Requiring Attention
        </div>
        <div className="mt-2 text-2xl font-extrabold tracking-tight text-white tabular-nums">
          {attentionCount}{' '}
          <span className="text-base font-normal text-[#8b9cba]">/ {totalClients}</span>
        </div>
        <div className="mt-2 flex items-center gap-1.5 text-xs text-[#8b9cba]">
          <span
            className={`font-semibold ${
              attentionCount > 0 ? 'text-[#ff5d6c]' : 'text-[#2fd48a]'
            }`}
          >
            {attentionCount > 0 ? '● Action needed' : '✓ All healthy'}
          </span>
          <span>rules-based alerts</span>
        </div>
        <div
          className={`pointer-events-none absolute right-0 top-0 h-24 w-24 rounded-full blur-xl ${
            attentionCount > 0 ? 'bg-[#ff5d6c]/10' : 'bg-[#2fd48a]/10'
          }`}
        />
      </div>
    </section>
  );
}
