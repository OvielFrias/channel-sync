import { money, ratioText } from '../lib/dateRange';

interface KpiStripProps {
  currency: string | null;
  totalSpend: number | null;
  totalRevenue: number | null;
  blendedMer: number | null;
  attentionCount: number;
  totalClients: number;
}

export function KpiStrip({
  currency,
  totalSpend,
  totalRevenue,
  blendedMer,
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
          {money(totalSpend, currency, 0)}
        </div>
        <div className="mt-2 text-xs text-[#8b9cba]">Meta, synced days in range</div>
        <div className="pointer-events-none absolute right-0 top-0 h-24 w-24 rounded-full bg-[#4f8cff]/10 blur-xl" />
      </div>

      {/* Revenue Card */}
      <div className="relative overflow-hidden rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0f1524] p-4 shadow-md">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#8b9cba]">
          Store Net Sales
        </div>
        <div className="mt-2 text-2xl font-extrabold tracking-tight text-white tabular-nums">
          {money(totalRevenue, currency, 0)}
        </div>
        <div className="mt-2 text-xs text-[#8b9cba]">Shopify, synced days in range</div>
        <div className="pointer-events-none absolute right-0 top-0 h-24 w-24 rounded-full bg-[#2fd48a]/10 blur-xl" />
      </div>

      {/* Blended ROAS Card */}
      <div className="relative overflow-hidden rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0f1524] p-4 shadow-md">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#8b9cba]">
          Blended MER
        </div>
        <div className="mt-2 text-2xl font-extrabold tracking-tight text-white tabular-nums">
          {ratioText(blendedMer)}
        </div>
        <div className="mt-2 text-xs text-[#8b9cba]">Shopify net sales / Meta spend</div>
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
