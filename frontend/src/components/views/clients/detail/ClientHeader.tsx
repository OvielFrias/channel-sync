import { useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ArrowLeft, Mail, Megaphone, MoreHorizontal, Plug, Plus, ShoppingBag } from 'lucide-react';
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

function statusDotClass(status: string) {
  if (status === 'connected') return 'bg-success';
  if (status === 'awaiting_install' || status === 'not_registered') return 'bg-warning';
  return 'bg-muted-foreground';
}

const channelShortcuts = {
  shopify: { icon: ShoppingBag, tab: 'inventory' },
  meta_ads: { icon: Megaphone, tab: 'ads' },
  klaviyo: { icon: Mail, tab: 'email' },
  omnisend: { icon: Mail, tab: 'email' },
} as const;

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
    <header className="flex min-w-0 flex-col items-start gap-3 sm:gap-4">
      <div className="flex w-full flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <Link
            href="/clients"
            className="mb-1 inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            Clients
          </Link>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h1 className="min-w-0 text-xl font-semibold tracking-tight wrap-anywhere sm:text-2xl">{client.name}</h1>
            <span className="shrink-0" title={statusTitle}>
              <StatusDot status={healthStatus} noData={healthNoData} label={statusLabel} />
            </span>
          </div>
          {healthReasons && healthReasons.length > 0 && (
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{healthReasons.join(' · ')}</p>
          )}
        </div>
        <div className="ml-auto flex max-w-full items-center gap-1.5 sm:gap-2">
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
      </div>

      {(integrations.length > 0 || (isAdmin && connectablePlatforms(integrations).length > 0)) && (
        <div role="group" aria-label="Client connections" className="flex min-w-0 flex-wrap items-center gap-1.5">
          {integrations.map((integration) => {
            const shortcut = channelShortcuts[integration.platform as keyof typeof channelShortcuts];
            const Icon = shortcut?.icon ?? Plug;
            const label = platformLabel(integration.platform);
            const state = connectionLabel(integration.connectionStatus);
            const connected = integration.connectionStatus === 'connected';

            return (
              <Button
                key={integration.id}
                type="button"
                variant="outline"
                size="sm"
                aria-label={`${label} — ${state}`}
                title={`${label} · ${state}`}
                onClick={() => onSelectTab(shortcut?.tab ?? 'overview')}
                className="h-8 gap-1.5 bg-background px-2.5 text-xs"
              >
                <Icon className="size-3.5 text-muted-foreground" aria-hidden />
                {label}
                <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', statusDotClass(integration.connectionStatus))} />
                {!connected && <span className="font-normal text-muted-foreground">{state}</span>}
              </Button>
            );
          })}
          {isAdmin && connectablePlatforms(integrations).length > 0 && (
            <Button type="button" variant="outline" size="sm" onClick={onConnectPlatform} className="h-8 gap-1.5 border-dashed px-2.5 text-xs text-muted-foreground">
              <Plus className="size-3.5" aria-hidden />
              Connect
            </Button>
          )}
        </div>
      )}
    </header>
  );
}
