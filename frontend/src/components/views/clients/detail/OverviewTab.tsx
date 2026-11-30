import { useState } from 'react';
import { ChevronRight, Mail, Megaphone, Plus, ShoppingBag } from 'lucide-react';
import { cn, formatCurrency } from '@/lib/utils';
import { formatAgo, isStale } from '@/lib/relative-time';
import {
  SERIES,
  availableSeries,
  formatSeriesValue,
  useOverviewChartPrefs,
  visibleSeries,
  type SeriesDef,
} from '@/lib/overview-chart';
import type { ClientNote, ClientOverview, Integration, OverviewEmailSend } from '@/types';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/section';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { OverviewChart } from '@/components/OverviewChart';
import {
  connectionStateLabel,
  platformLabel,
} from '@/components/views/clients/channels';
import { NOTE_TYPE_LABEL } from './note-types';

export interface OverviewTabProps {
  overview: ClientOverview;
  notes: ClientNote[];
  integrations: Integration[];
  /** Period of the data, e.g. "Last 30 days" or "Oct 1 – Oct 31, 2026"; labels the daily table. */
  rangeLabel?: string;
  onSelectTab: (tab: string) => void;
  onAddNote?: () => void;
}

/** Days the daily table shows before "Show all". */
const RECENT_DAYS = 7;
const EMAIL_PLATFORMS = new Set(['klaviyo', 'omnisend']);
const emailRevenueSeries = SERIES.find(def => def.key === 'emailRevenue') as SeriesDef;

function formatDateLabel(dateStr: string) {
  return new Date(dateStr + 'T00:00:00Z').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function listLabels(labels: string[]) {
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
}

function DailyMetricsTable({
  overview,
  series,
  rangeLabel,
}: {
  overview: ClientOverview;
  series: SeriesDef[];
  rangeLabel?: string;
}) {
  const [showAll, setShowAll] = useState(false);
  const hasEmail = overview.hasEmail === true;
  // Email revenue and sends sit beside the chosen series whenever the client has email.
  const columns = hasEmail && !series.includes(emailRevenueSeries) ? [...series, emailRevenueSeries] : series;
  const sendsByDate = new Map<string, OverviewEmailSend[]>();
  for (const send of overview.emailCampaigns ?? []) {
    sendsByDate.set(send.date, [...(sendsByDate.get(send.date) ?? []), send]);
  }
  const newestFirst = [...overview.days].reverse();
  const canExpand = newestFirst.length > RECENT_DAYS;
  const shown = showAll ? newestFirst : newestFirst.slice(0, RECENT_DAYS);

  return (
    <Section
      title="Daily metrics"
      description={rangeLabel ?? `${overview.days.length} days`}
      action={
        canExpand && (
          <Button size="sm" variant="ghost" className="text-xs" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
            {showAll ? `Show latest ${RECENT_DAYS}` : `Show all ${newestFirst.length} days`}
          </Button>
        )
      }
    >
      {newestFirst.length === 0 ? (
        <p className="text-xs text-muted-foreground">No days in this range.</p>
      ) : (
        <Table className="text-xs [&_td]:px-3 [&_td]:py-2 [&_th]:h-8 [&_th]:px-3">
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              {columns.map(def => (
                <TableHead key={def.key} className="text-right">{def.label}</TableHead>
              ))}
              {hasEmail && <TableHead className="text-right">Email sends</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map(day => {
              const sends = sendsByDate.get(day.date) ?? [];
              return (
                <TableRow key={day.date}>
                  <TableCell className="whitespace-nowrap font-medium">{formatDateLabel(day.date)}</TableCell>
                  {columns.map(def => (
                    <TableCell key={def.key} className="text-right tabular-nums">
                      {formatSeriesValue(def, def.value(day))}
                    </TableCell>
                  ))}
                  {hasEmail && (
                    <TableCell
                      className="text-right tabular-nums"
                      title={sends.map(send => send.name ?? 'Untitled campaign').join('\n') || undefined}
                    >
                      {day.emailSends ?? '—'}
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}

export function OverviewTab({
  overview,
  notes,
  integrations,
  rangeLabel,
  onSelectTab,
  onAddNote,
}: OverviewTabProps) {
  const [chartPrefs, setChartPrefs] = useOverviewChartPrefs();
  const series = visibleSeries(chartPrefs, availableSeries(overview));

  // Find upcoming / active notes (max 3)
  const todayIso = new Date().toISOString().slice(0, 10);
  const activeOrUpcomingNotes = notes
    .filter((n) => {
      const end = n.endDate ? n.endDate.slice(0, 10) : n.startDate.slice(0, 10);
      return end >= todayIso;
    })
    .slice(0, 3);
  const hasActiveNotes = activeOrUpcomingNotes.length > 0;
  // No active note? Fall back to the latest three so the panel never looks empty
  // while old context exists, and label the section honestly.
  const displayNotes = hasActiveNotes
    ? activeOrUpcomingNotes
    : [...notes].reverse().slice(0, 3);

  // Integration map for short labels
  const integrationMap = new Map(integrations.map((i) => [i.id, i]));

  return (
    // One scroll area for the whole tab: on lg the page is fixed height and this root scrolls,
    // below lg the page itself scrolls. Nothing inside has its own scrollbar.
    <div className="lg:min-h-0 lg:flex-1 lg:overflow-y-auto [scrollbar-width:thin]">
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:items-start">
        <div className="flex min-w-0 flex-col gap-5">
          <Section
            title="Daily performance"
            description={`${listLabels(series.map((def) => def.label)) || 'No series'} by day.`}
          >
            <OverviewChart
              overview={overview}
              prefs={chartPrefs}
              onPrefsChange={setChartPrefs}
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

          <DailyMetricsTable overview={overview} series={series} rangeLabel={rangeLabel} />
        </div>

        <aside className="flex min-w-0 flex-col gap-5 lg:rounded-xl lg:bg-canvas/70 lg:p-5">
          {/* Channel Breakdown */}
          <Section
            title="Channel breakdown"
          >
            {overview.channels.length === 0 ? (
              <p className="text-xs text-muted-foreground">No active channels reporting data.</p>
            ) : (
              <div className="divide-y">
                {overview.channels.map((chan) => {
                  const intg = integrationMap.get(chan.integrationId);
                  const label = platformLabel(chan.platform);
                  const accountName = intg?.accountName?.trim();
                  const isShopify = chan.platform === 'shopify';
                  const isMeta = chan.platform === 'meta_ads';
                  const isEmail = EMAIL_PLATFORMS.has(chan.platform);
                  const targetTab = isShopify ? 'inventory' : isMeta ? 'ads' : isEmail ? 'email' : 'overview';
                  const stateLabel = intg ? connectionStateLabel(intg.connectionStatus) : null;
                  const needsSetup = intg ? intg.connectionStatus !== 'connected' : false;
                  const updatedAt = formatAgo(chan.lastDataAt);
                  const Icon = isShopify ? ShoppingBag : isEmail ? Mail : Megaphone;

                  const totalMetric = isShopify ? overview.totals.revenue : overview.totals.spend;
                  const chanMetric = isShopify ? chan.revenue : chan.spend;
                  const sharePct = totalMetric > 0 ? Math.min(100, (chanMetric / totalMetric) * 100) : 0;

                  return (
                    <button
                      key={chan.integrationId}
                      type="button"
                      onClick={() => onSelectTab(targetTab)}
                      className="flex w-full flex-col gap-2 rounded-sm py-3 text-left transition-colors hover:bg-muted/30 focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="shrink-0 text-sm font-medium">{label}</span>
                          {accountName && accountName !== label && (
                            <span className="truncate text-xs text-muted-foreground" title={accountName}>{accountName}</span>
                          )}
                        </div>
                        <ChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                      </div>

                      <div className="flex items-baseline justify-between text-xs">
                        <span className="font-medium tabular-nums">
                          {isShopify ? (
                            <>
                              {formatCurrency(chan.revenue)}{' '}
                              <span className="font-normal text-muted-foreground">· {chan.orders} orders</span>
                            </>
                          ) : isEmail ? (
                            // Email accounts report no spend; their revenue is on the Email tab.
                            <span className="font-normal text-muted-foreground">Email performance</span>
                          ) : (
                            <>
                              {formatCurrency(chan.spend)}{' '}
                              <span className="font-normal text-muted-foreground">spend</span>
                            </>
                          )}
                        </span>
                        <span className="text-right text-[11px]">
                          {stateLabel && (
                            <span
                              className={cn(
                                'block',
                                needsSetup ? 'text-warning' : 'text-muted-foreground',
                              )}
                            >
                              {stateLabel}
                            </span>
                          )}
                          <span
                            className={cn(
                              'block',
                              isStale(chan.lastDataAt) ? 'text-warning' : 'text-muted-foreground',
                            )}
                          >
                            {updatedAt ? `Updated ${updatedAt}` : 'No data yet'}
                          </span>
                        </span>
                      </div>

                      {/* Share bar */}
                      {!isEmail && (
                        <div aria-hidden className="h-1 w-full overflow-hidden rounded-full bg-border/70">
                          <div
                            className="h-full rounded-full bg-primary/55 transition-all"
                            style={{ width: `${sharePct}%` }}
                          />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </Section>

          {/* Upcoming / active notes mini-list */}
          <Section
            title={hasActiveNotes ? 'Active notes' : 'Recent notes'}
            action={
              onAddNote && (
                <Button size="sm" variant="ghost" onClick={onAddNote}>
                  <Plus aria-hidden className="size-3.5" />
                  Add note
                </Button>
              )
            }
          >
            {displayNotes.length === 0 ? (
              <p className="text-xs text-muted-foreground">No notes recorded.</p>
            ) : (
              <div className="space-y-2.5">
                {displayNotes.map((note) => (
                  <article key={note.id} className="rounded-md border bg-background/70 p-3 text-xs wrap-anywhere">
                    <div className="flex flex-wrap items-center justify-between gap-x-2 text-[11px] text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {NOTE_TYPE_LABEL[note.type]}
                      </span>
                      <span>
                        {formatDateLabel(note.startDate.slice(0, 10))}
                        {note.endDate && ` – ${formatDateLabel(note.endDate.slice(0, 10))}`}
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
    </div>
  );
}
