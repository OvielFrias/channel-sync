import { describe, expect, it } from 'vitest';
import {
  ROUTES,
  SETTINGS_NAV_ITEMS,
  isConnectionsPath,
  isSettingsPath,
  settingsNavItems,
  validateSafeNextPath,
} from './routes';

describe('validateSafeNextPath', () => {
  it('accepts safe relative paths', () => {
    expect(validateSafeNextPath('/clients')).toBe('/clients');
    expect(validateSafeNextPath('/shopify?connected=1')).toBe('/shopify?connected=1');
  });

  it('rejects open redirects and login loops', () => {
    expect(validateSafeNextPath('//evil.com')).toBe(ROUTES.home);
    expect(validateSafeNextPath('/\\evil.com')).toBe(ROUTES.home);
    expect(validateSafeNextPath('https://evil.com')).toBe(ROUTES.home);
    expect(validateSafeNextPath('/login')).toBe(ROUTES.home);
    expect(validateSafeNextPath('/login/extra')).toBe(ROUTES.home);
  });

  it('falls back when next is missing', () => {
    expect(validateSafeNextPath(null)).toBe(ROUTES.home);
    expect(validateSafeNextPath(undefined)).toBe(ROUTES.home);
  });
});

describe('isConnectionsPath', () => {
  it('matches /settings and /settings/connections', () => {
    expect(isConnectionsPath(ROUTES.settings)).toBe(true);
    expect(isConnectionsPath(ROUTES.connections)).toBe(true);
    expect(isConnectionsPath('/settings/connections?shopify=connected')).toBe(true);
  });

  it('matches legacy integration paths and aliases', () => {
    expect(isConnectionsPath('/integrations')).toBe(true);
    expect(isConnectionsPath('/integrations/shopify')).toBe(true);
    expect(isConnectionsPath('/shopify')).toBe(true);
    expect(isConnectionsPath('/shopify?connected=1')).toBe(true);
    expect(isConnectionsPath('/meta-ads')).toBe(true);
  });

  it('rejects unrelated paths', () => {
    expect(isConnectionsPath('/')).toBe(false);
    expect(isConnectionsPath('/clients')).toBe(false);
    expect(isConnectionsPath('/trends')).toBe(false);
  });
});

describe('isSettingsPath', () => {
  it('matches canonical settings paths and subpaths', () => {
    expect(isSettingsPath('/settings')).toBe(true);
    expect(isSettingsPath('/settings/connections')).toBe(true);
    expect(isSettingsPath('/settings/billing')).toBe(true);
    expect(isSettingsPath('/settings?tab=all')).toBe(true);
  });

  it('matches legacy alias paths', () => {
    expect(isSettingsPath('/integrations')).toBe(true);
    expect(isSettingsPath('/shopify')).toBe(true);
    expect(isSettingsPath('/meta-ads')).toBe(true);
  });

  it('rejects non-settings paths', () => {
    expect(isSettingsPath('/')).toBe(false);
    expect(isSettingsPath('/clients')).toBe(false);
    expect(isSettingsPath('/trends')).toBe(false);
    expect(isSettingsPath('/alerts')).toBe(false);
    expect(isSettingsPath('/developer')).toBe(false);
  });
});

describe('SETTINGS_NAV_ITEMS', () => {
  // Narrowed from "Connections is the sole entry": the redesign-integration port adds
  // Meta app and Presentation after it, and org invites adds Members before Presentation.
  // Connections stays first and keeps its aliases. MCP sign-in adds Connected apps, for everyone.
  it('defines Connections first, then Meta app, Members, Connected apps and Presentation', () => {
    expect(SETTINGS_NAV_ITEMS.map((item) => item.label)).toEqual(['Connections', 'Meta app', 'Members', 'Connected apps', 'Presentation']);
    const [connections] = SETTINGS_NAV_ITEMS;
    expect(connections.label).toBe('Connections');
    expect(connections.href).toBe(ROUTES.connections);
    expect(connections.match('/settings/connections')).toBe(true);
    expect(connections.match('/settings')).toBe(true);
    expect(connections.match('/integrations')).toBe(true);
  });

  it('hides admin-only sections from non-admins', () => {
    expect(settingsNavItems(true).map((item) => item.href)).toEqual([
      ROUTES.connections,
      ROUTES.metaApp,
      ROUTES.connectedApps,
      ROUTES.presentation,
    ]);
    expect(settingsNavItems(false).map((item) => item.href)).toEqual([ROUTES.connections, ROUTES.connectedApps, ROUTES.presentation]);
  });

  it('shows Members only to owners and admins of the selected organization', () => {
    expect(settingsNavItems(false, true).map((item) => item.href)).toEqual([
      ROUTES.connections,
      ROUTES.members,
      ROUTES.connectedApps,
      ROUTES.presentation,
    ]);
    expect(settingsNavItems(true, false).map((item) => item.href)).not.toContain(ROUTES.members);
  });
});
