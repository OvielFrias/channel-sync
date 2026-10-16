import type { Client, HealthStatus } from '../types';
import { money, ratioText } from '../lib/dateRange';

export interface ClientDataCard {
  client: Client;
  status: HealthStatus;
  statusLabel: string;
  currency: string | null;
  roas: number | null;
  cpa: number | null;
  spend: number | null;
  revenue: number | null;
  note: string;
}

interface ClientHealthGridProps {
  clients: ClientDataCard[];
  selectedClientId: string | null;
  onSelectClient: (clientId: string) => void;
}

export function ClientHealthGrid({
  clients,
  selectedClientId,
  onSelectClient,
}: ClientHealthGridProps) {
  if (clients.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#23304a] bg-[#111827]/50 p-8 text-center text-[#8b9cba]">
        <p className="text-sm font-medium">No client accounts found.</p>
        <p className="mt-1 text-xs text-[#5d6d8a]">
          {import.meta.env.DEV
            ? 'Click “Seed Demo Data” in the sidebar or “+ Add Client” above to get started.'
            : 'Add a client, or ask your administrator to assign you access.'}
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {clients.map(({ client, status, statusLabel, currency, roas, cpa, spend, revenue, note }) => {
        const isSelected = selectedClientId === client.id;

        const pillStyles = {
          stable: 'border-[#2fd48a]/35 bg-[#2fd48a]/15 text-[#7ff0bd]',
          warn: 'border-[#ffb547]/35 bg-[#ffb547]/15 text-[#ffd08a]',
          bad: 'border-[#ff5d6c]/40 bg-[#ff5d6c]/15 text-[#ff9aa4]',
        }[status];

        return (
          <div
            key={client.id}
            onClick={() => onSelectClient(client.id)}
            className={`group cursor-pointer rounded-xl border p-4 transition-all ${
              isSelected
                ? 'border-[#4f8cff] bg-gradient-to-br from-[#162238] to-[#101726] shadow-lg shadow-[#4f8cff]/15 ring-1 ring-[#4f8cff]/50'
                : 'border-[#1a2438] bg-gradient-to-br from-[#131b2c] to-[#0f1523] hover:-translate-y-0.5 hover:border-[#2c3d5e]'
            }`}
          >
            {/* Header: Name and Status */}
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white group-hover:text-[#cfe0ff]">
                  {client.name}
                </h3>
                <span className="text-[11px] text-[#8b9cba]">
                  Timezone: {client.reportingTimezone}
                </span>
              </div>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wider ${pillStyles}`}
              >
                {statusLabel}
              </span>
            </div>

            {/* Metrics Row */}
            <div className="mt-4 grid grid-cols-2 gap-2 rounded-lg bg-[#0a0e18]/60 p-2.5">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-[#8b9cba]">
                  ROAS
                </div>
                <div className="text-sm font-bold text-white tabular-nums">
                  {ratioText(roas)}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-[#8b9cba]">
                  CPA
                </div>
                <div className="text-sm font-bold text-white tabular-nums">
                  {money(cpa, currency)}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-[#8b9cba]">
                  Spend
                </div>
                <div className="text-xs font-semibold text-[#8b9cba] tabular-nums">
                  {money(spend, currency, 0)}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-[#8b9cba]">
                  Net Sales
                </div>
                <div className="text-xs font-semibold text-[#7ff0bd] tabular-nums">
                  {money(revenue, currency, 0)}
                </div>
              </div>
            </div>

            {/* Note */}
            {note && (
              <div className="mt-3 border-t border-dashed border-[#1a2438] pt-2 text-[11px] text-[#b9c7de]">
                {note}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
