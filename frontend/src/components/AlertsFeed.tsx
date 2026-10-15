import { useMemo, useState } from 'react';
import { AlertOctagon, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { AlertItem } from '@/types';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface AlertsFeedProps {
  alerts: AlertItem[];
}

const SEVERITY = {
  bad: { label: 'Critical', icon: AlertOctagon, tone: 'text-destructive' },
  warn: { label: 'Warning', icon: AlertTriangle, tone: 'text-warning' },
  good: { label: 'Stable', icon: CheckCircle2, tone: 'text-success' },
} as const;

const FILTERS = ['all', 'bad', 'warn', 'good'] as const;
const MAX_VISIBLE = 6;

export function AlertsFeed({ alerts }: AlertsFeedProps) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const [showAll, setShowAll] = useState(false);

  const filtered = useMemo(
    () => (filter === 'all' ? alerts : alerts.filter((alert) => alert.severity === filter)),
    [alerts, filter],
  );
  const visible = showAll ? filtered : filtered.slice(0, MAX_VISIBLE);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Alerts</CardTitle>
        <CardDescription>Automated rule-based detection</CardDescription>
        <div className="mt-2 flex flex-wrap gap-1">
          {FILTERS.map((key) => (
            <Button
              key={key}
              type="button"
              variant={filter === key ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => {
                setFilter(key);
                setShowAll(false);
              }}
            >
              {key === 'all' ? 'All' : SEVERITY[key].label}
            </Button>
          ))}
        </div>
      </CardHeader>
      <CardContent>
        {filtered.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            No alerts for this filter.
          </p>
        ) : (
          <>
            <ul className="divide-y divide-border">
              {visible.map((alert) => {
                const severity = SEVERITY[alert.severity];
                const Icon = severity.icon;
                return (
                  <li key={alert.id} className="flex gap-3 py-3">
                    <Icon className={cn('mt-0.5 size-4 shrink-0', severity.tone)} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-medium">{alert.title}</p>
                        <span className="shrink-0 text-xs text-muted-foreground">{alert.time}</span>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        <span className="font-medium text-foreground">{alert.clientName}</span> ·{' '}
                        {alert.message}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
            {filtered.length > MAX_VISIBLE && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mt-2 w-full"
                onClick={() => setShowAll((value) => !value)}
              >
                {showAll ? 'Show fewer' : `Show all (${filtered.length})`}
              </Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
