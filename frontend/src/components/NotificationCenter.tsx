import { useState } from 'react';
import type { AlertItem } from '../types';
import { IconAlerts, IconCheck } from './Icons';

const demoNotifications: AlertItem[] = [
  {
    id: 'notification-roas',
    title: 'ROAS needs attention',
    clientName: 'Move Fwd',
    time: '12m ago',
    severity: 'bad',
    message: 'ROAS dropped to 1.82x and CPA is above the configured ceiling.',
  },
  {
    id: 'notification-inventory',
    title: 'Inventory runway warning',
    clientName: 'Keto Kitchen',
    time: '45m ago',
    severity: 'warn',
    message: 'Top Shopify SKUs are below the configured stock-day threshold.',
  },
  {
    id: 'notification-sync',
    title: 'Shopify sync completed',
    clientName: 'Integration',
    time: '2h ago',
    severity: 'good',
    message: 'Orders and revenue metrics were verified across connected stores.',
  },
];

export function NotificationCenter() {
  const [open, setOpen] = useState(false);
  const [readIds, setReadIds] = useState<string[]>([]);
  const unreadCount = demoNotifications.filter((notification) => !readIds.includes(notification.id)).length;

  const markAllRead = () => setReadIds(demoNotifications.map((notification) => notification.id));

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ''}`}
        className="relative rounded-lg border border-[#23304a] bg-[#111827] p-2 text-[#8b9cba] hover:bg-[#151d2e] hover:text-white"
      >
        <IconAlerts className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#ff5d6c] px-1 text-[9px] font-bold text-white">
            {unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-11 z-40 w-80 rounded-xl border border-[#23304a] bg-[#111827] p-3 shadow-2xl">
          <div className="mb-2 flex items-center justify-between border-b border-[#1a2438] pb-2">
            <div>
              <h2 className="text-sm font-bold text-white">Notifications</h2>
              <p className="text-[11px] text-[#8b9cba]">{unreadCount} unread updates</p>
            </div>
            <button
              type="button"
              onClick={markAllRead}
              className="flex items-center gap-1 text-[11px] font-semibold text-[#8bb5ff] hover:text-white"
            >
              <IconCheck className="h-3 w-3" /> Mark all read
            </button>
          </div>
          <div className="space-y-2">
            {demoNotifications.map((notification) => {
              const isRead = readIds.includes(notification.id);
              const color = notification.severity === 'bad' ? '#ff5d6c' : notification.severity === 'warn' ? '#ffb547' : '#2fd48a';
              return (
                <button
                  type="button"
                  key={notification.id}
                  onClick={() => setReadIds((current) => current.includes(notification.id) ? current : [...current, notification.id])}
                  className={`w-full rounded-lg border-l-2 p-3 text-left transition-colors hover:bg-[#1a2438] ${isRead ? 'border-[#23304a] opacity-60' : 'border-[#23304a]'}`}
                  style={{ borderLeftColor: color }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-bold text-white">{notification.title}</span>
                    <span className="text-[10px] text-[#5d6d8a]">{notification.time}</span>
                  </div>
                  <span className="mt-1 block text-[10px] font-bold uppercase tracking-wider text-[#8b9cba]">{notification.clientName}</span>
                  <p className="mt-1 text-xs leading-relaxed text-[#b0bed6]">{notification.message}</p>
                </button>
              );
            })}
          </div>
          <p className="mt-3 border-t border-[#1a2438] pt-2 text-[10px] text-[#5d6d8a]">
            Demo notifications are currently generated from dashboard alert fixtures.
          </p>
        </div>
      )}
    </div>
  );
}
