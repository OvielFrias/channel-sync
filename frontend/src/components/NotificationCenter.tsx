import { useMemo, useState } from 'react';
import { Bell, Check } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useRules } from '@/context/RulesContext';
import { useClientsHealth } from '@/lib/use-clients-health';
import { ROUTES } from '@/lib/routes';
import { cn } from '@/lib/utils';
import { buildAlertFeed } from '@/components/AlertsFeed';
import { Link } from '@/components/ui/link';
import { StatusDot } from '@/components/ui/status-dot';

/** Bell + panel mirroring the Alerts page, derived from the same rule evaluation. */
export function NotificationCenter() {
  const [open, setOpen] = useState(false);
  const [readIds, setReadIds] = useState<string[]>([]);
  const { isLoggedIn } = useAuth();
  const { rules } = useRules();
  const { items, stockAlerts } = useClientsHealth('30d', { skip: !isLoggedIn });

  const notifications = useMemo(
    () => buildAlertFeed(items, rules, stockAlerts),
    [items, rules, stockAlerts],
  );
  const unreadCount = notifications.filter((n) => !readIds.includes(n.id)).length;

  const markRead = (id: string) =>
    setReadIds((current) => (current.includes(id) ? current : [...current, id]));
  const markAllRead = () => setReadIds(notifications.map((n) => n.id));
  const openAlert = (id: string) => {
    markRead(id);
    setOpen(false);
  };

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
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-medium tabular-nums text-primary-foreground">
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
              {notifications.length > 0 && (
                <button
                  type="button"
                  onClick={markAllRead}
                  className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                  <Check className="size-3.5" /> Mark all read
                </button>
              )}
            </div>
            {notifications.length === 0 ? (
              <p className="px-3 py-5 text-center text-xs text-muted-foreground">
                Nothing needs attention.
              </p>
            ) : (
              <ul className="-mx-3 divide-y">
                {notifications.map((notification) => {
                  const isRead = readIds.includes(notification.id);
                  return (
                    <li key={notification.id}>
                      <Link
                        href={ROUTES.clientDetail(notification.clientId)}
                        onClick={() => openAlert(notification.id)}
                        className={cn(
                          'flex w-full items-start gap-2.5 px-3 py-2.5 transition-colors hover:bg-muted/50',
                          isRead && 'opacity-50',
                        )}
                      >
                        <StatusDot status={notification.severity} dotOnly className="mt-0.5 shrink-0" />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">{notification.title}</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            <span className="font-medium text-foreground">{notification.clientName}</span> ·{' '}
                            {notification.message}
                          </span>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="border-t pt-2">
              <Link
                href={ROUTES.alerts}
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
