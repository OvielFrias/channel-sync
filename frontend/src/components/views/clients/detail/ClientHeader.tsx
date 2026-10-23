import { useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ChevronLeft, MoreHorizontal, Plus, ShoppingBag, Megaphone } from 'lucide-react';
import { navigate } from '@/lib/router';
import { cn } from '@/lib/utils';
import { healthLabel } from '@/lib/client-health';
import type { Client, HealthStatus, Integration } from '@/types';
import { Button } from '@/components/ui/button';
import { Link } from '@/components/ui/link';
import { StatusDot } from '@/components/ui/status-dot';
import {
  channelLabel,
  connectionLabel,
  shortAccountLabel,
} from '@/components/views/clients/channels';
import type { DateRangePreset } from './date-range';

export interface ClientHeaderProps {
  client: Client;
  healthStatus: HealthStatus;
  /** No spend or revenue in range: show "No data", never "On track". */
  healthNoData?: boolean;
  healthReasons?: string[];
  integrations: Integration[];
  isAdmin: boolean;
  activeRange: DateRangePreset;
  onSelectRange: (range: DateRangePreset) => void;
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

export function ClientHeader({
  client,
  healthStatus,
  healthNoData = false,
  healthReasons,
  integrations,
  isAdmin,
  activeRange,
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

        {/* Channel chips */}
        <div className="flex flex-wrap items-center gap-1.5 sm:ml-2">
          {integrations.map((intg) => {
            const isShopify = intg.platform === 'shopify';
            const isMeta = intg.platform === 'meta_ads';
            const label = shortAccountLabel(intg);
            const state = connectionLabel(intg.connectionStatus);
            const targetTab = isShopify ? 'orders' : isMeta ? 'ads' : 'overview';

            return (
              <button
                key={intg.id}
                type="button"
                aria-label={`${channelLabel(intg)} — ${state}`}
                title={`${intg.sourceAccountId} · ${state}`}
                onClick={() => onSelectTab(targetTab)}
                className="inline-flex items-center gap-1.5 rounded-full border bg-muted/40 px-2 py-0.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
              >
                {isShopify ? (
                  <ShoppingBag className="size-3 text-muted-foreground" />
                ) : isMeta ? (
                  <Megaphone className="size-3 text-muted-foreground" />
                ) : null}
                <span className="font-mono">{label}</span>
                <span
                  aria-hidden
                  className={cn('size-1.5 rounded-full', statusDotClass(intg.connectionStatus))}
                />
              </button>
            );
          })}

          {isAdmin && (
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
        {/* Date range segmented control */}
        <div
          role="group"
          aria-label="Date range"
          className="inline-flex items-center rounded-md border bg-muted/30 p-0.5 text-xs"
        >
          {(['7d', '30d', '90d'] as const).map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={activeRange === r}
              onClick={() => onSelectRange(r)}
              className={cn(
                'rounded-sm px-2.5 py-1 font-medium transition-colors',
                activeRange === r
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {r.toUpperCase()}
            </button>
          ))}
        </div>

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
