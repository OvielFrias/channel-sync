import type { TimeRange } from '../types';
import { useAuth } from '../context/AuthContext';
import { IconRefresh } from './Icons';

interface TopBarProps {
  title: string;
  subtitle: string;
  timeRange: TimeRange;
  onTimeRangeChange: (range: TimeRange) => void;
  onRefresh: () => void;
  onAddClient?: () => void;
}

export function TopBar({
  title,
  subtitle,
  timeRange,
  onTimeRangeChange,
  onRefresh,
  onAddClient,
}: TopBarProps) {
  const { isAdmin } = useAuth();

  return (
    <header className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-[#1a2438] pb-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-white">{title}</h1>
        <p className="text-sm text-[#8b9cba]">{subtitle}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        {/* Time range segmented picker */}
        <div className="flex items-center rounded-lg border border-[#23304a] bg-[#111827] p-1">
          {(['7', '14', '30', 'ytd'] as TimeRange[]).map((r) => (
            <button
              key={r}
              onClick={() => onTimeRangeChange(r)}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-all ${
                timeRange === r
                  ? 'bg-[#4f8cff]/20 text-[#cfe0ff] shadow-sm ring-1 ring-[#4f8cff]/40'
                  : 'text-[#8b9cba] hover:text-white'
              }`}
            >
              {r === 'ytd' ? 'YTD' : `${r}d`}
            </button>
          ))}
        </div>

        {/* Refresh button */}
        <button
          onClick={onRefresh}
          className="flex items-center gap-1.5 rounded-lg border border-[#23304a] bg-[#111827] px-3 py-1.5 text-xs font-medium text-[#8b9cba] hover:bg-[#151d2e] hover:text-white"
          title="Refresh dataset from backend"
        >
          <IconRefresh className="h-3.5 w-3.5" />
          <span>Refresh</span>
        </button>

        {/* Add Client button (admin only) */}
        {onAddClient && (
          <button
            onClick={onAddClient}
            disabled={!isAdmin}
            className={`flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#4f8cff] to-[#6f7dff] px-3.5 py-1.5 text-xs font-semibold text-white shadow-md shadow-[#4f8cff]/25 transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40`}
            title={isAdmin ? 'Create a new client account' : 'Admin role required to create clients'}
          >
            <span>+ Add Client</span>
          </button>
        )}
      </div>
    </header>
  );
}
