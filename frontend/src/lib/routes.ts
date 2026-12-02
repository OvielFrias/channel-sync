import type { LucideIcon } from 'lucide-react';
import {
  BellRing,
  Bot,
  KeyRound,
  LayoutDashboard,
  MonitorPlay,
  Plug,
  Terminal,
  TrendingUp,
  UserPlus,
  Users,
} from 'lucide-react';

/** Canonical application paths — use for nav links and post-login redirects. */
export const ROUTES = {
  home: '/',
  login: '/login',
  resetPassword: '/reset-password',
  clients: '/clients',
  clientDetail: (id: string) => `/clients/${id}`,
  trends: '/trends',
  alerts: '/alerts',
  settings: '/settings',
  connections: '/settings/connections',
  metaApp: '/settings/meta',
  presentation: '/settings/presentation',
  members: '/settings/members',
  connectedApps: '/settings/connected-apps',
  /** MCP sign-in: the backend sends the browser to /consent?request=<id>. */
  consent: '/consent',
  /** Invite links: /invite#<token>. The token stays in the fragment, out of server logs. */
  invite: '/invite',
  /** Legacy alias; renders Settings → Connections. */
  integrations: '/integrations',
  developer: '/developer',
} as const;

export interface NavItem {
  label: string;
  icon: LucideIcon;
  href: string;
  match: (path: string) => boolean;
  alert?: boolean;
  /** Platform admins only; hidden from everyone else. */
  adminOnly?: boolean;
  /** OWNERs and ADMINs of the selected organization only. */
  managerOnly?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { label: 'Overview', icon: LayoutDashboard, href: ROUTES.home, match: (p) => p === ROUTES.home },
  {
    label: 'Clients',
    icon: Users,
    href: ROUTES.clients,
    match: (p) => p.startsWith(ROUTES.clients),
  },
  { label: 'Trends', icon: TrendingUp, href: ROUTES.trends, match: (p) => p === ROUTES.trends },
  {
    label: 'Alerts',
    icon: BellRing,
    href: ROUTES.alerts,
    match: (p) => p === ROUTES.alerts || p === '/rules',
    alert: true,
  },
];

/** Legacy paths that still resolve to Settings → Connections. */
export const CONNECTION_ALIAS_PATHS = ['/shopify', '/meta-ads'] as const;

/** True when `path` is the Connections settings section or one of its aliases. */
export function isConnectionsPath(path: string): boolean {
  const pathname = path.split('?')[0] ?? path;
  return (
    pathname === ROUTES.settings ||
    pathname === ROUTES.connections ||
    pathname.startsWith(`${ROUTES.integrations}`) ||
    (CONNECTION_ALIAS_PATHS as readonly string[]).includes(pathname)
  );
}

/** Settings navigation items — single source of truth for settings pages. */
export const SETTINGS_NAV_ITEMS: NavItem[] = [
  {
    label: 'Connections',
    icon: Plug,
    href: ROUTES.connections,
    match: isConnectionsPath,
  },
  {
    label: 'Meta app',
    icon: KeyRound,
    href: ROUTES.metaApp,
    match: (p) => p === ROUTES.metaApp,
    adminOnly: true,
  },
  {
    label: 'Members',
    icon: UserPlus,
    href: ROUTES.members,
    match: (p) => p === ROUTES.members,
    managerOnly: true,
  },
  {
    label: 'Connected apps',
    icon: Bot,
    href: ROUTES.connectedApps,
    match: (p) => p === ROUTES.connectedApps,
  },
  {
    label: 'Presentation',
    icon: MonitorPlay,
    href: ROUTES.presentation,
    match: (p) => p === ROUTES.presentation,
  },
];

/** The settings sections this user can open. */
export function settingsNavItems(isAdmin: boolean, managesOrganization = false): NavItem[] {
  return SETTINGS_NAV_ITEMS.filter(
    (item) => (isAdmin || !item.adminOnly) && (managesOrganization || !item.managerOnly),
  );
}

/** True when `path` is any settings section or legacy alias. */
export function isSettingsPath(path: string): boolean {
  const pathname = path.split('?')[0] ?? path;
  return (
    pathname === ROUTES.settings ||
    pathname.startsWith(`${ROUTES.settings}/`) ||
    isConnectionsPath(pathname)
  );
}

export const DEVELOPER_NAV_ITEM: NavItem = {
  label: 'Developer',
  icon: Terminal,
  href: ROUTES.developer,
  match: (p) =>
    p.startsWith(ROUTES.developer) ||
    ['/metrics', '/metrics-explorer', '/analysis', '/math-lab', '/access'].includes(p),
};

/** Validates `next` return paths: same-origin relative only, never back to login. */
export function validateSafeNextPath(raw: string | null | undefined): string {
  if (!raw) return ROUTES.home;

  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return ROUTES.home;
  }

  if (!decoded.startsWith('/') || decoded.startsWith('//') || decoded.startsWith('/\\')) {
    return ROUTES.home;
  }

  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(decoded)) {
    return ROUTES.home;
  }

  const pathname = decoded.split('?')[0] ?? decoded;
  if (pathname === ROUTES.login || pathname.startsWith(`${ROUTES.login}/`)) {
    return ROUTES.home;
  }

  return decoded;
}

export function loginRedirectUrl(returnPath: string): string {
  return `${ROUTES.login}?next=${encodeURIComponent(returnPath)}`;
}

export function isLoginPath(path: string): boolean {
  return path === ROUTES.login;
}
