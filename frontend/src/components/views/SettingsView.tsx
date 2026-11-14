import { useEffect, type ReactNode } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useOrganization } from '@/context/OrganizationContext';
import { ROUTES, settingsNavItems } from '@/lib/routes';
import { replaceNavigate, useRoute } from '@/lib/router';
import { Page } from '@/components/ui/page-layout';
import { ConnectionsView } from './integrations/ConnectionsView';
import { ConnectedApps } from './settings/ConnectedApps';
import { MembersView } from './settings/MembersView';
import { MetaAppView } from './settings/MetaAppView';
import { PresentationView } from './settings/PresentationView';

const SECTION_COMPONENTS: Record<string, () => ReactNode> = {
  [ROUTES.connections]: () => <ConnectionsView />,
  [ROUTES.metaApp]: () => <MetaAppView />,
  [ROUTES.members]: () => <MembersView />,
  [ROUTES.connectedApps]: () => <ConnectedApps />,
  [ROUTES.presentation]: () => <PresentationView />,
};

/**
 * Settings view shell: renders the active settings page mapped from
 * `SETTINGS_NAV_ITEMS`. The left sidebar (desktop) or top header (mobile)
 * hosts the settings navigation. `/settings` opens Connections for platform
 * admins and Presentation for everyone else; a section the user cannot open
 * falls back the same way.
 */
export function SettingsView() {
  const { path } = useRoute();
  const { isAdmin } = useAuth();
  const { manages, loading } = useOrganization();
  const matched =
    path === ROUTES.settings && !isAdmin
      ? undefined
      : settingsNavItems(isAdmin, manages).find((item) => item.match(path));
  const fallback = isAdmin ? ROUTES.connections : ROUTES.presentation;

  // Wait for the organization list: whether Members opens depends on the role in it.
  useEffect(() => {
    if (!matched && !loading) replaceNavigate(fallback);
  }, [matched, fallback, loading]);

  if (!matched && loading) return null;
  return <Page className="lg:flex-none">{SECTION_COMPONENTS[matched?.href ?? fallback]()}</Page>;
}
