import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { Bell, Check } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useDemoMode } from '@/context/DemoModeContext';
import {
  GET_NOTIFICATIONS,
  MARK_ALL_NOTIFICATIONS_READ,
  MARK_NOTIFICATION_READ,
} from '@/lib/graphql';
import { ROUTES } from '@/lib/routes';
import { cn } from '@/lib/utils';
import type { Notification } from '@/types';
import { Link } from '@/components/ui/link';
import { StatusDot } from '@/components/ui/status-dot';
import { DATA_REQUEST_METRIC_TYPE, DataRequestDownload } from '@/components/DataRequestDownload';

type NotificationsQuery = {
  notifications: {
    edges: { node: Notification }[];
  };
  notificationUnreadCount: number;
};

export function NotificationCenter() {
  const [open, setOpen] = useState(false);
  const [severity, setSeverity] = useState<'ALL' | 'INFO' | 'WARNING' | 'CRITICAL'>('ALL');
  const [readState, setReadState] = useState<'ALL' | 'UNREAD' | 'READ'>('ALL');
  const [clientId, setClientId] = useState('ALL');
  const { isLoggedIn } = useAuth();
  const { on: presenting } = useDemoMode();
  const notificationFilter = useMemo(() => ({
    includeDismissed: false,
    ...(severity !== 'ALL' ? { severity: [severity] } : {}),
    ...(readState === 'UNREAD' ? { read: false } : {}),
    ...(readState === 'READ' ? { read: true } : {}),
    ...(clientId !== 'ALL' ? { clientId } : {}),
  }), [severity, readState, clientId]);
  const { data, loading, error } = useQuery<NotificationsQuery>(GET_NOTIFICATIONS, {
    variables: { first: 25, filter: notificationFilter },
    skip: !isLoggedIn,
  });
  const [markRead] = useMutation(MARK_NOTIFICATION_READ, {
    refetchQueries: [GET_NOTIFICATIONS],
  });
  const [markAllRead] = useMutation(MARK_ALL_NOTIFICATIONS_READ, {
    refetchQueries: [GET_NOTIFICATIONS],
  });

  const notifications = data?.notifications.edges.map(({ node }) => node) ?? [];
  const unreadCount = data?.notificationUnreadCount ?? 0;
  const clients = [...new Map(notifications.map((item) => [item.clientId, item.clientName])).entries()]
    .map(([id, name]) => ({ id, name }));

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
          <button type="button" aria-hidden tabIndex={-1} onClick={() => setOpen(false)} className="fixed inset-0 z-40 cursor-default" />
          <div className="absolute right-0 top-9 z-50 w-80 max-w-[min(20rem,calc(100vw-2rem))] rounded-md border bg-popover p-3 lg:right-auto lg:left-0">
            <div className="flex items-center justify-between pb-2">
              <h2 className="text-sm font-medium">
                Notifications
                {unreadCount > 0 && (
                  <span className="text-xs font-normal text-muted-foreground"> · {unreadCount} unread</span>
                )}
              </h2>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void markAllRead({ variables: { filter: notificationFilter } })}
                  className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                  <Check className="size-3.5" /> Mark all read
                </button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1 pb-2">
              <label className="text-[10px] text-muted-foreground">
                Severity
                <select
                  aria-label="Filter notification severity"
                  value={severity}
                  onChange={(event) => setSeverity(event.target.value as typeof severity)}
                  className="mt-1 h-7 w-full rounded-md border bg-background px-1 text-xs text-foreground"
                >
                  <option value="ALL">All</option>
                  <option value="INFO">Info</option>
                  <option value="WARNING">Warning</option>
                  <option value="CRITICAL">Critical</option>
                </select>
              </label>
              <label className="text-[10px] text-muted-foreground">
                Read
                <select
                  aria-label="Filter notification read state"
                  value={readState}
                  onChange={(event) => setReadState(event.target.value as typeof readState)}
                  className="mt-1 h-7 w-full rounded-md border bg-background px-1 text-xs text-foreground"
                >
                  <option value="ALL">All</option>
                  <option value="UNREAD">Unread</option>
                  <option value="READ">Read</option>
                </select>
              </label>
              <label className="text-[10px] text-muted-foreground">
                Client
                <select
                  aria-label="Filter notification client"
                  value={clientId}
                  onChange={(event) => setClientId(event.target.value)}
                  className="mt-1 h-7 w-full rounded-md border bg-background px-1 text-xs text-foreground"
                >
                  <option value="ALL">All</option>
                  {clients.map((client) => (
                    <option key={client.id} value={client.id}>{client.name}</option>
                  ))}
                </select>
              </label>
            </div>
            {loading ? (
              <p className="px-3 py-5 text-center text-xs text-muted-foreground">Loading notifications…</p>
            ) : error ? (
              <p role="alert" className="px-3 py-5 text-center text-xs text-destructive">
                Could not load notifications.
              </p>
            ) : notifications.length === 0 ? (
              <p className="px-3 py-5 text-center text-xs text-muted-foreground">Nothing needs attention.</p>
            ) : (
              <ul className="-mx-3 divide-y">
                {notifications.map((notification) => (
                  <li key={notification.id}>
                    <Link
                      href={notification.destination?.path || ROUTES.clientDetail(notification.clientId)}
                      onClick={() => {
                        if (!presenting && !notification.read) {
                          void markRead({ variables: { id: notification.id, read: true } });
                        }
                        setOpen(false);
                      }}
                      className={cn(
                        'flex w-full items-start gap-2.5 px-3 py-2.5 transition-colors hover:bg-muted/50',
                        notification.read && 'opacity-50',
                      )}
                    >
                      <StatusDot status={notification.severity === 'CRITICAL' ? 'bad' : 'warn'} dotOnly className="mt-0.5 shrink-0" />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{notification.title}</span>
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          <span className="font-medium text-foreground">{notification.clientName}</span> · {notification.message}
                        </span>
                      </span>
                    </Link>
                    {!presenting && notification.metricType === DATA_REQUEST_METRIC_TYPE && notification.subjectKey && (
                      <DataRequestDownload clientId={notification.clientId} requestKey={notification.subjectKey} />
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="border-t pt-2">
              <Link href={ROUTES.alerts} onClick={() => setOpen(false)} className="text-xs text-accent-blue underline-offset-4 hover:underline">
                View all alerts
              </Link>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
