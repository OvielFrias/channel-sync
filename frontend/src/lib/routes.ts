import type { LucideIcon } from 'lucide-react';
import {
  BellRing,
  LayoutDashboard,
  Sparkles,
  Terminal,
  TrendingUp,
  Users,
} from 'lucide-react';

/** Canonical application paths — use for nav links and post-login redirects. */
export const ROUTES = {
  home: '/',
  login: '/login',
  clients: '/clients',
  clientDetail: (id: string) => `/clients/${id}`,
  trends: '/trends',
  alerts: '/alerts',
  integrations: '/integrations',
  developer: '/developer',
} as const;

export interface NavItem {
  label: string;
  icon: LucideIcon;
  href: string;
  match: (path: string) => boolean;
  alert?: boolean;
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
  {
    label: 'Integrations',
    icon: Sparkles,
    href: ROUTES.integrations,
    match: (p) =>
      p.startsWith(ROUTES.integrations) || p === '/shopify' || p === '/meta-ads',
  },
];

export const DEVELOPER_NAV_ITEM: NavItem = {
  label: 'Developer',
  icon: Terminal,
  href: ROUTES.developer,
  match: (p) =>
    p.startsWith(ROUTES.developer) ||
    ['/metrics', '/metrics-explorer', '/analysis', '/math-lab', '/access'].includes(p),
};

/**
 * Validates `next` return paths: same-origin relative only, never back to login.
 * Switch to `useAuth().status` in the route guard when session hardening (#47) lands.
 */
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
