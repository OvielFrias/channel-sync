import { PackageX } from 'lucide-react';
import { ROUTES } from '@/lib/routes';
import { cn } from '@/lib/utils';
import { Link } from '@/components/ui/link';
import type { Notification } from '@/types';

/**
 * The open low-stock count for one client, from the alerts the backend persisted. Renders
 * nothing when the client has no open stock alert, so cards stay quiet by default.
 */
export function StockAlertBadge({
  count,
  className,
}: {
  count: number | undefined;
  className?: string;
}) {
  if (!count) return null;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-md bg-warning/10 px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-warning',
        className,
      )}
    >
      <PackageX aria-hidden className="size-3" />
      {count === 1 ? 'Low stock' : `${count} low stock`}
    </span>
  );
}

/**
 * One line of stock warning under a client name on a dashboard card. It reads the persisted
 * alerts instead of evaluating anything, so a card and the bell always say the same thing.
 */
export function StockWarningLine({
  alerts,
  className,
}: {
  alerts: Notification[];
  className?: string;
}) {
  if (alerts.length === 0) return null;
  const warning =
    alerts.length === 1 ? alerts[0]!.title : `${alerts.length} products below their stock thresholds`;
  return (
    <Link
      href={ROUTES.alerts}
      className={cn(
        'mt-0.5 flex items-center gap-1 text-xs font-normal text-warning hover:underline',
        className,
      )}
      title={alerts.map((alert) => `${alert.title}: ${alert.message}`).join(' · ')}
    >
      <PackageX aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{warning}</span>
    </Link>
  );
}
