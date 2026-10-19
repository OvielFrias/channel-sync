import type { ReactNode } from 'react';
import { ROUTES, SETTINGS_NAV_ITEMS } from '@/lib/routes';
import { useRoute } from '@/lib/router';
import { Page } from '@/components/ui/page-layout';
import { ConnectionsView } from './integrations/ConnectionsView';

const SECTION_COMPONENTS: Record<string, () => ReactNode> = {
  [ROUTES.connections]: () => <ConnectionsView />,
};

/**
 * Settings view shell: renders the active settings page mapped from
 * `SETTINGS_NAV_ITEMS`. The left sidebar (desktop) or top header (mobile)
 * hosts the settings navigation. Connections is the only section today.
 */
export function SettingsView() {
  const { path } = useRoute();
  const activeItem =
    SETTINGS_NAV_ITEMS.find((item) => item.match(path)) ?? SETTINGS_NAV_ITEMS[0];
  const Component =
    (activeItem && SECTION_COMPONENTS[activeItem.href]) ?? (() => <ConnectionsView />);

  return (
    <Page className="lg:flex-none">
      {Component()}
    </Page>
  );
}
