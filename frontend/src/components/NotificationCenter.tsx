import { useMemo, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { Bell, Check } from 'lucide-react';
import { GET_CLIENTS } from '@/lib/graphql';
import { useAuth } from '@/context/AuthContext';
import { useRules } from '@/context/RulesContext';
import { evaluateClients } from '@/lib/client-health';
import { cn } from '@/lib/utils';
import { buildAlerts } from '@/components/AlertsFeed';
import { Link } from '@/components/ui/link';
import { StatusDot } from '@/components/ui/status-dot';
import type { AlertItem, Client, HealthStatus } from '@/types';

const SEVERITY_STATUS: Record<AlertItem['severity'], HealthStatus> = {
  bad: 'bad',
  warn: 'warn',
  good: 'stable',
};

/** Bell + panel mirroring the Alerts feed, derived from the same rules evaluation. */
export function NotificationCenter() {
  const [open, setOpen] = useState(false);
  const [readIds, setReadIds] = useState<string[]>([]);
  const { isLoggedIn } = useAuth();
  const { rules } = useRules();
  const { data } = useQuery<{ clients: Client[] }>(GET_CLIENTS, { skip: !isLoggedIn });

  const notifications = useMemo(
    () => buildAlerts(evaluateClients(data?.clients ?? [], rules), rules),
    [data?.clients, rules],
  );
  const unreadCount = notifications.filter((n) => !readIds.includes(n.id)).length;

  const markRead = (id: string) =>
    setReadIds((current) => (current.includes(id) ? current : [...current, id]));
  const markAllRead = () => setReadIds(notifications.map((n) => n.id));

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ''}`}
        aria-expanded={open}
        className="relative flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
      >
        <Bell className="size-4" />
        {unreadCount > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 text-[9px] font-medium tabular-nums text-background">
            {unreadCount}
          </span>
        )}
      </button>

      {open && (
        <>
          <button
            type="button"
            aria-hidden
            tabIndex={-1}
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-40 cursor-default"
          />
          {/* Mobile: right-aligned to the top-bar bell. lg+: open to the RIGHT of the
              sidebar bell, over the main content, so it doesn't overflow the viewport. */}
          <div className="absolute right-0 top-9 z-50 w-80 max-w-[min(20rem,calc(100vw-2rem))] rounded-md border bg-popover p-3 lg:right-auto lg:left-0">
            <div className="flex items-center justify-between pb-2">
              <h2 className="text-sm font-medium">
                Notifications
                {unreadCount > 0 && (
                  <span className="text-xs font-normal text-muted-foreground"> · {unreadCount} unread</span>
                )}
              </h2>
              <button
                type="button"
                onClick={markAllRead}
                className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <Check className="size-3.5" /> Mark all read
              </button>
            </div>
            <ul className="-mx-3 divide-y">
              {notifications.map((notification) => {
                const isRead = readIds.includes(notification.id);
                return (
                  <li key={notification.id}>
                    <button
                      type="button"
                      onClick={() => markRead(notification.id)}
                      className={cn(
                        'flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/50',
                        isRead && 'opacity-50',
                      )}
                    >
                      <div className="flex min-w-0 items-start gap-2.5">
                        <StatusDot status={SEVERITY_STATUS[notification.severity]} dotOnly className="mt-0.5 shrink-0" />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{notification.title}</p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            <span className="font-medium text-foreground">{notification.clientName}</span> ·{' '}
                            {notification.message}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 text-xs text-muted-foreground">{notification.time}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="border-t pt-2">
              <Link
                href="/alerts"
                onClick={() => setOpen(false)}
                className="text-xs text-accent-blue underline-offset-4 hover:underline"
              >
                View all alerts
              </Link>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
