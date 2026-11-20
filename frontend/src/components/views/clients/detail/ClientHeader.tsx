import { useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { AlertTriangle, Check, ChevronLeft, MoreHorizontal, Plus } from 'lucide-react';
import { navigate } from '@/lib/router';
import { cn } from '@/lib/utils';
import { healthLabel } from '@/lib/client-health';
import type { Client, HealthStatus, Integration } from '@/types';
import { Button } from '@/components/ui/button';
import { Link } from '@/components/ui/link';
import { StatusDot } from '@/components/ui/status-dot';
import {
  connectablePlatforms,
  connectionLabel,
  platformLabel,
} from '@/components/views/clients/channels';
import type { DateRangeValue } from '@/lib/date-range';
import { DateRangePicker, type DateRangeSelection } from './DateRangePicker';

export interface ClientHeaderProps {
  client: Client;
  healthStatus: HealthStatus;
  /** No spend or revenue in range: show "No data", never "On track". */
  healthNoData?: boolean;
  healthReasons?: string[];
  integrations: Integration[];
  isAdmin: boolean;
  range: DateRangeValue;
  /** The latest day the range picker offers. */
  today: string;
  onSelectRange: (selection: DateRangeSelection) => void;
  onSelectTab: (tab: string) => void;
  onConnectPlatform: () => void;
  onOpenTimezone: () => void;
  /** Organization OWNERs and ADMINs may delete the client. */
  canDelete: boolean;
  onDeleteClient: () => void;
}

/** The tab that shows a channel's data. */
function channelTab(platform: string) {
  if (platform === 'shopify') return 'inventory';
  if (platform === 'meta_ads') return 'ads';
  if (platform === 'klaviyo' || platform === 'omnisend') return 'email';
  return 'overview';
}

export function ClientHeader({
  client,
  healthStatus,
  healthNoData = false,
  healthReasons,
  integrations,
  isAdmin,
  range,
  today,
  onSelectRange,
  onSelectTab,
  onConnectPlatform,
  onOpenTimezone,
  canDelete,
  onDeleteClient,
}: ClientHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const statusLabel = healthLabel({ status: healthStatus, noData: healthNoData });
  const statusTitle =
    healthReasons && healthReasons.length > 0 ? healthReasons.join(' · ') : statusLabel;

  return (
    <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <Link
          href="/clients"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronLeft className="size-4" />
          Clients
        </Link>
        <span aria-hidden className="text-border">/</span>
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{client.name}</h1>
            <span title={statusTitle}>
              <StatusDot status={healthStatus} noData={healthNoData} label={statusLabel} />
            </span>
          </div>
          {healthReasons && healthReasons.length > 0 && (
            <p className="text-xs text-muted-foreground">{healthReasons.join(' · ')}</p>
          )}
        </div>

        {/* Channel chips: one per connected platform, with a check when it is working. */}
        <div className="flex flex-wrap items-center gap-1.5 sm:ml-2">
          {integrations.map((intg) => {
            const connected = intg.connectionStatus === 'connected';
            const state = connectionLabel(intg.connectionStatus);
            const name = platformLabel(intg.platform);

            return (
              <button
                key={intg.id}
                type="button"
                aria-label={`${name}: ${state}`}
                title={`${name} · ${intg.sourceAccountId} · ${state}`}
                onClick={() => onSelectTab(channelTab(intg.platform))}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium transition-colors',
                  connected
                    ? 'bg-muted/40 text-foreground hover:bg-muted'
                    : 'border-warning/40 bg-warning/10 text-warning hover:bg-warning/15',
                )}
              >
                {connected ? (
                  <Check aria-hidden className="size-3 text-success" />
                ) : (
                  <AlertTriangle aria-hidden className="size-3" />
                )}
                {name}
              </button>
            );
          })}

          {isAdmin && connectablePlatforms(integrations).length > 0 && (
            <button
              type="button"
              onClick={onConnectPlatform}
              className="inline-flex items-center gap-1 rounded-full border border-dashed px-2 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:border-foreground hover:text-foreground"
            >
              <Plus className="size-3" />
              Connect
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 self-end sm:self-auto">
        <DateRangePicker value={range} today={today} onChange={onSelectRange} />

        {/* Overflow menu: admin settings, plus delete for organization owners/admins */}
        {(isAdmin || canDelete) && (
          <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenu.Trigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Client settings menu">
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                className="z-50 min-w-44 overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md animate-in fade-in-80"
              >
                {isAdmin && (
                  <>
                    <DropdownMenu.Item
                      className="relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-xs outline-none hover:bg-accent hover:text-accent-foreground data-[highlighted]:bg-accent"
                      onSelect={() => {
                        setMenuOpen(false);
                        onOpenTimezone();
                      }}
                    >
                      Reporting timezone
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className="relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-xs outline-none hover:bg-accent hover:text-accent-foreground data-[highlighted]:bg-accent"
                      onSelect={() => {
                        setMenuOpen(false);
                        navigate('/settings/connections');
                      }}
                    >
                      Manage connections
                    </DropdownMenu.Item>
                  </>
                )}
                {canDelete && (
                  <>
                    {isAdmin && <DropdownMenu.Separator className="-mx-1 my-1 h-px bg-border" />}
                    <DropdownMenu.Item
                      className="relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-xs text-destructive outline-none hover:bg-destructive/10 data-[highlighted]:bg-destructive/10"
                      onSelect={() => {
                        setMenuOpen(false);
                        onDeleteClient();
                      }}
                    >
                      Delete client
                    </DropdownMenu.Item>
                  </>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
      </div>
    </header>
  );
}
