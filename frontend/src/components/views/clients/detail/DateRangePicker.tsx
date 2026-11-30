import { useState } from 'react';
import { Popover } from 'radix-ui';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  MAX_RANGE_DAYS,
  addDays,
  formatRangeLabel,
  rangeLength,
  type DateRangePreset,
  type DateRangeValue,
} from '@/lib/date-range';

/** A preset keeps its own URL value (and the snapshot-backed ranges); every other choice is a custom from/to. */
export type DateRangeSelection = { preset: DateRangePreset } | { from: string; to: string };

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const MONTH_LABEL = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const DAY_ARIA = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

/** The first of the month `offset` months after the month of `iso`. */
function monthStart(iso: string, offset = 0) {
  const date = new Date(`${iso.slice(0, 7)}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 10);
}

function quickRanges(today: string): { label: string; selection: DateRangeSelection }[] {
  const thisMonth = monthStart(today);
  const lastMonth = monthStart(today, -1);
  return [
    { label: 'Today', selection: { from: today, to: today } },
    { label: 'Yesterday', selection: { from: addDays(today, -1), to: addDays(today, -1) } },
    { label: 'Last 7 days', selection: { preset: '7d' } },
    { label: 'Last 14 days', selection: { from: addDays(today, -13), to: today } },
    { label: 'Last 30 days', selection: { preset: '30d' } },
    { label: 'Last 90 days', selection: { preset: '90d' } },
    { label: 'This month', selection: { from: thisMonth, to: today } },
    { label: 'Last month', selection: { from: lastMonth, to: addDays(thisMonth, -1) } },
  ];
}

function isActive(selection: DateRangeSelection, value: DateRangeValue) {
  return 'preset' in selection
    ? selection.preset === value.preset
    : !value.preset && selection.from === value.from && selection.to === value.to;
}

function Month({ start, from, to, today, onPick }: {
  start: string;
  from: string | null;
  to: string | null;
  today: string;
  onPick: (day: string) => void;
}) {
  const firstWeekday = new Date(`${start}T12:00:00Z`).getUTCDay();
  const days = rangeLength(start, addDays(monthStart(start, 1), -1));
  return (
    <div className="w-full min-w-0 min-[730px]:w-[14rem]">
      <p className="mb-2 text-center text-sm font-medium">{MONTH_LABEL.format(new Date(`${start}T12:00:00Z`))}</p>
      <div className="grid grid-cols-7 text-center text-xs text-muted-foreground">
        {WEEKDAYS.map((day) => <span key={day} className="py-1">{day}</span>)}
      </div>
      <div className="grid grid-cols-7">
        {Array.from({ length: firstWeekday }, (_, i) => <span key={`blank-${i}`} />)}
        {Array.from({ length: days }, (_, i) => {
          const day = addDays(start, i);
          const isEnd = day === from || day === to;
          const inRange = from != null && to != null && day > from && day < to;
          return (
            <button
              key={day}
              type="button"
              disabled={day > today}
              aria-label={DAY_ARIA.format(new Date(`${day}T12:00:00Z`))}
              aria-pressed={isEnd || inRange}
              onClick={() => onPick(day)}
              className={cn(
                'h-8 text-sm tabular-nums transition-colors focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring disabled:text-muted-foreground/40',
                isEnd && 'rounded-md bg-primary font-medium text-primary-foreground',
                inRange && 'bg-accent text-accent-foreground',
                !isEnd && !inRange && 'rounded-md hover:bg-accent',
                day === today && !isEnd && 'font-semibold underline underline-offset-4',
              )}
            >
              {Number(day.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** One date range for the whole client page: quick ranges on the left, a two-month calendar for any days on the right. */
export function DateRangePicker({ value, today, onChange }: {
  value: DateRangeValue;
  /** The latest pickable day, YYYY-MM-DD. */
  today: string;
  onChange: (selection: DateRangeSelection) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<{ from: string | null; to: string | null }>({ from: null, to: null });
  const [month, setMonth] = useState(() => monthStart(today, -1));

  const openChange = (next: boolean) => {
    if (next) {
      setDraft({ from: value.from, to: value.to });
      setMonth(monthStart(value.to, -1));
    }
    setOpen(next);
  };
  const choose = (selection: DateRangeSelection) => {
    onChange(selection);
    setOpen(false);
  };
  // First click starts a new range; the second ends it, in whichever order the days were picked.
  const pick = (day: string) => {
    if (!draft.from || draft.to) return setDraft({ from: day, to: null });
    setDraft(day < draft.from ? { from: day, to: draft.from } : { from: draft.from, to: day });
  };

  const tooLong = draft.from != null && draft.to != null && rangeLength(draft.from, draft.to) > MAX_RANGE_DAYS;
  const ready = draft.from != null && draft.to != null && !tooLong;

  return (
    <Popover.Root open={open} onOpenChange={openChange}>
      <Popover.Trigger asChild>
        <Button variant="outline" size="sm" aria-label={`Date range: ${formatRangeLabel(value)}`}>
          <CalendarDays className="size-4" />
          {formatRangeLabel(value)}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 flex max-h-[var(--radix-popover-content-available-height)] w-[min(20rem,calc(100vw-1rem))] flex-col gap-3 overflow-y-auto rounded-xl border bg-background p-3 shadow-lg min-[730px]:w-max min-[730px]:flex-row"
        >
          <div role="group" aria-label="Quick ranges" className="grid grid-cols-2 gap-1 min-[730px]:flex min-[730px]:w-32 min-[730px]:flex-col min-[730px]:border-r min-[730px]:pr-3">
            {quickRanges(today).map(({ label, selection }) => (
              <button
                key={label}
                type="button"
                aria-pressed={isActive(selection, value)}
                onClick={() => choose(selection)}
                className={cn(
                  'min-h-8 rounded-md px-2 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring',
                  isActive(selection, value) && 'bg-accent font-medium',
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex items-start gap-1 min-[730px]:gap-3">
              <Button variant="ghost" size="icon-sm" aria-label="Previous month" onClick={() => setMonth(monthStart(month, -1))}>
                <ChevronLeft className="size-4" />
              </Button>
              <div className="hidden min-[730px]:block">
                <Month start={month} from={draft.from} to={draft.to} today={today} onPick={pick} />
              </div>
              <Month start={monthStart(month, 1)} from={draft.from} to={draft.to} today={today} onPick={pick} />
              <Button variant="ghost" size="icon-sm" aria-label="Next month" disabled={monthStart(month, 2) > today}
                onClick={() => setMonth(monthStart(month, 1))}>
                <ChevronRight className="size-4" />
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-sm">
              <span className={cn('text-muted-foreground', tooLong && 'text-destructive')}>
                {tooLong
                  ? `Pick ${MAX_RANGE_DAYS} days or fewer.`
                  : draft.from && draft.to
                    ? formatRangeLabel({ from: draft.from, to: draft.to, preset: null })
                    : draft.from
                      ? 'Pick the last day'
                      : 'Pick the first day'}
              </span>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>Cancel</Button>
                <Button size="sm" disabled={!ready} onClick={() => ready && choose({ from: draft.from!, to: draft.to! })}>Apply</Button>
              </div>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
