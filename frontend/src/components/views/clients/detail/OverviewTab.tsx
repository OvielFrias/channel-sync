import { ChevronRight, Megaphone, Plus, ShoppingBag } from 'lucide-react';
import { formatCurrency } from '@/lib/utils';
import type { ClientNote, ClientOverview, Integration } from '@/types';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/section';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TrendOverlayChart, type DailyPoint } from '@/components/TrendOverlayChart';
import { shortAccountLabel } from '@/components/views/clients/channels';

export interface OverviewTabProps {
  overview: ClientOverview;
  notes: ClientNote[];
  integrations: Integration[];
  onSelectTab: (tab: string) => void;
  onAddNote?: () => void;
}

function formatRelativeTime(dateStr: string | null | undefined): string {
  if (!dateStr) return 'No data yet';
  const time = new Date(dateStr.length === 10 ? `${dateStr}T00:00:00Z` : dateStr).getTime();
  if (isNaN(time)) return dateStr;
  const now = Date.now();
  const diffSec = Math.floor((now - time) / 1000);
  if (diffSec < 60) return 'Updated just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Updated ${diffMin}m ago`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `Updated ${diffHour}h ago`;
  const diffDay = Math.floor(diffHour / 24);
  return `Updated ${diffDay}d ago`;
}

function formatDateLabel(dateStr: string) {
  return new Date(dateStr + 'T00:00:00Z').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function OverviewTab({
  overview,
  notes,
  integrations,
  onSelectTab,
  onAddNote,
}: OverviewTabProps) {
  // Transform daily points for TrendOverlayChart
  const dailyPoints: DailyPoint[] = overview.days.map((d) => ({
    date: d.date,
    label: formatDateLabel(d.date),
    spend: d.spend,
    revenue: d.revenue,
    roas: d.spend > 0 ? Number((d.revenue / d.spend).toFixed(2)) : 0,
  }));

  // Find upcoming / active notes (max 3)
  const todayIso = new Date().toISOString().slice(0, 10);
  const activeOrUpcomingNotes = notes
    .filter((n) => {
      const end = n.endDate ? n.endDate.slice(0, 10) : n.startDate.slice(0, 10);
      return end >= todayIso;
    })
    .slice(0, 3);
  const displayNotes = activeOrUpcomingNotes.length > 0 ? activeOrUpcomingNotes : notes.slice(0, 3);

  // Integration map for short labels
  const integrationMap = new Map(integrations.map((i) => [i.id, i]));

  return (
    <div className="flex flex-col gap-6 lg:grid lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:gap-8">
      {/* Left Column (2/3) */}
      <div className="flex min-w-0 flex-col gap-5 lg:min-h-0 lg:overflow-y-auto">
        <Section
          title="Spend vs revenue"
          description="Meta ad spend and Shopify revenue with blended MER."
        >
          <TrendOverlayChart
            data={dailyPoints}
            roasLabel="MER"
            notes={notes.map((n) => ({
              id: n.id,
              startDate: n.startDate,
              endDate: n.endDate,
              title: n.title,
              type: n.type,
              body: n.body,
            }))}
          />
        </Section>

        <Section title="Daily metrics" description={`${overview.days.length} days`}>
          <div className="max-h-72 overflow-y-auto">
            <Table className="text-xs [&_td]:px-3 [&_td]:py-2 [&_th]:h-8 [&_th]:px-3">
              <TableHeader className="sticky top-0 bg-background shadow-xs">
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Spend</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                  <TableHead className="text-right">MER</TableHead>
                  <TableHead className="text-right">Orders</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...overview.days].reverse().map((day) => {
                  const mer = day.spend > 0 ? (day.revenue / day.spend).toFixed(2) : null;
                  return (
                    <TableRow key={day.date}>
                      <TableCell className="whitespace-nowrap font-medium">
                        {formatDateLabel(day.date)}
                      </TableCell>
                      <TableCell className="text-right font-mono tabular-nums text-muted-foreground">
                        {formatCurrency(day.spend, 2)}
                      </TableCell>
                      <TableCell className="text-right font-mono tabular-nums">
                        {formatCurrency(day.revenue, 2)}
                      </TableCell>
                      <TableCell className="text-right font-mono tabular-nums">
                        {mer != null ? `${mer}x` : '—'}
                      </TableCell>
                      <TableCell className="text-right font-mono tabular-nums text-muted-foreground">
                        {day.orders}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </Section>
      </div>

      {/* Right Column (1/3) */}
      <aside className="flex min-w-0 flex-col gap-5 lg:min-h-0 lg:border-l lg:pl-8 lg:overflow-y-auto">
        {/* Channel Breakdown */}
        <Section
          title="Channel breakdown"
          description="Performance and activity by connected account."
        >
          {overview.channels.length === 0 ? (
            <p className="text-xs text-muted-foreground">No active channels reporting data.</p>
          ) : (
            <div className="divide-y">
              {overview.channels.map((chan) => {
                const intg = integrationMap.get(chan.integrationId);
                const label = intg ? shortAccountLabel(intg) : chan.sourceAccountId;
                const isShopify = chan.platform === 'shopify';
                const isMeta = chan.platform === 'meta_ads';
                const targetTab = isShopify ? 'orders' : isMeta ? 'ads' : 'overview';

                const totalMetric = isShopify ? overview.totals.revenue : overview.totals.spend;
                const chanMetric = isShopify ? chan.revenue : chan.spend;
                const sharePct = totalMetric > 0 ? Math.min(100, (chanMetric / totalMetric) * 100) : 0;

                return (
                  <button
                    key={chan.integrationId}
                    type="button"
                    onClick={() => onSelectTab(targetTab)}
                    className="flex w-full flex-col gap-1.5 py-3 text-left transition-colors first:pt-0 last:pb-0 hover:bg-muted/30"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {isShopify ? (
                          <ShoppingBag className="size-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <Megaphone className="size-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <span className="font-mono text-xs font-medium truncate" title={chan.sourceAccountId}>
                          {label}
                        </span>
                      </div>
                      <ChevronRight className="size-3 text-muted-foreground" />
                    </div>

                    <div className="flex items-baseline justify-between text-xs">
                      <span className="font-mono font-medium">
                        {isShopify ? (
                          <>
                            {formatCurrency(chan.revenue)}{' '}
                            <span className="font-normal text-muted-foreground">· {chan.orders} orders</span>
                          </>
                        ) : (
                          <>
                            {formatCurrency(chan.spend)}{' '}
                            <span className="font-normal text-muted-foreground">spend</span>
                          </>
                        )}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {formatRelativeTime(chan.lastDataAt)}
                      </span>
                    </div>

                    {/* Share bar */}
                    <div className="h-1 w-full rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full rounded-full bg-primary transition-all"
                        style={{ width: `${Math.max(4, sharePct)}%` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </Section>

        {/* Upcoming / active notes mini-list */}
        <Section
          title="Active notes"
          description="Context for promo spikes and changes."
          action={
            onAddNote && (
              <Button size="sm" variant="ghost" onClick={onAddNote}>
                <Plus className="size-3.5" />
                Add
              </Button>
            )
          }
        >
          {displayNotes.length === 0 ? (
            <p className="text-xs text-muted-foreground">No notes recorded.</p>
          ) : (
            <div className="space-y-2.5">
              {displayNotes.map((note) => (
                <article key={note.id} className="rounded-md border p-2.5 text-xs">
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span className="font-medium text-foreground">{note.type}</span>
                    <span>
                      {new Date(note.startDate).toLocaleDateString()}
                      {note.endDate && ` – ${new Date(note.endDate).toLocaleDateString()}`}
                    </span>
                  </div>
                  <h4 className="mt-1 font-medium">{note.title}</h4>
                  <p className="mt-0.5 line-clamp-2 text-muted-foreground">{note.body}</p>
                </article>
              ))}
              <Button
                variant="outline"
                size="sm"
                className="w-full text-xs"
                onClick={() => onSelectTab('notes')}
              >
                View all notes ({notes.length})
              </Button>
            </div>
          )}
        </Section>
      </aside>
    </div>
  );
}
