import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Repository root (the directory that holds backend/, frontend/ and e2e/). */
export const repoRoot = path.resolve(here, '..', '..');
export const e2eDir = path.resolve(here, '..');
export const backendDir = path.join(repoRoot, 'backend');
export const frontendDir = path.join(repoRoot, 'frontend');
export const tmpDir = path.join(e2eDir, '.tmp');

/** Absolute SQLite file shared by the whole run. Prepared (migrated and seeded) before the backend starts. */
export const dbFile = process.env.E2E_DB_FILE
  ? path.resolve(process.env.E2E_DB_FILE)
  : path.join(tmpDir, 'e2e.db');

/**
 * Test-only ports, outside the 4000/5173 the development servers use so a running
 * `make run` never clashes with the suite.
 */
export const backendPort = Number(process.env.E2E_BACKEND_PORT ?? 4310);
export const frontendPort = Number(process.env.E2E_FRONTEND_PORT ?? 4311);

export const apiUrl = `http://127.0.0.1:${backendPort}/`;
export const appOrigin = `http://127.0.0.1:${frontendPort}`;

/** Not production secrets: they belong to the throwaway backend this suite starts. */
export const testJwtSecret = 'e2e-test-only-jwt-secret-not-for-production';
/** 32 random bytes, base64. Some connection reads require a well-formed key. */
export const testEncryptionKey = Buffer.alloc(32, 7).toString('base64');

/** Every outbound attempt the backend makes is logged here instead of reaching a third party. */
export const blockedOutboundLog = path.join(tmpDir, 'blocked-outbound.log');
export const networkGuard = path.join(e2eDir, 'support', 'network-guard.mjs');

export const demoOrganizationId = 'org-channelsync-demo';

/** Demo logins from RUN.md "Demo Logins". */
export const accounts = {
  admin: { email: 'admin@example.com', password: 'admin1234' },
  manager: { email: 'user@example.com', password: 'user1234' },
};

/**
 * The demo seed's three clients. Each has a deliberate health story: Urban Apparel
 * is healthy, Move Fwd has a MER drop warning, Keto Snacks breaches the MER floor
 * and the CPA ceiling. The manager account is assigned the first two.
 */
export const demoClients = {
  healthy: 'Urban Apparel Co',
  warning: 'Move Fwd Brand A',
  attention: 'Keto Snacks Direct',
};

/** Clients the manager account is assigned in the demo seed. */
export const managerClientNames = [demoClients.warning, demoClients.healthy];

/** The large dataset perf.spec.ts measures against; seeded by scripts/seed-perf.ts. */
export const perfAccount = { email: 'perf@example.com', password: 'perf1234' };
export const perfOrganizationName = 'E2E Perf Agency';
export const perfClientCount = 52;
export const perfMetricDays = 90;

/**
 * A separate organization with one Meta ad account and a placeholder token
 * (scripts/seed-sync.mjs). It exists so sync.spec.ts can use the Ads tab's sync
 * control without touching the demo workspace. Nothing is ever sent to Meta: the
 * control runs the backend's sample-data path (`syncMetaInsights(isMock: true)`).
 */
export const syncFixture = {
  email: 'sync-owner@example.com',
  password: 'sync1234',
  organizationId: 'org-e2e-sync',
  organizationName: 'E2E Sync Agency',
  clientId: 'e2e-sync-client',
  clientName: 'E2E Sync Brand',
  integrationId: 'e2e-sync-meta',
  sourceAccountId: 'act_e2e_sync_0001',
};

/** Environment for every node process that touches the test database. */
export function backendEnv(overrides = {}) {
  return {
    ...process.env,
    NODE_ENV: 'development',
    DATABASE_URL: 'file:' + dbFile.replaceAll('\\', '/'),
    JWT_SECRET: testJwtSecret,
    JWT_ACCESS_TTL: '15m',
    JWT_REFRESH_TTL_DAYS: '7',
    PORT: String(backendPort),
    FRONTEND_ORIGIN: appOrigin,
    ALLOW_DEMO_SEED: 'true',
    // No scheduled or startup sync: every sync in the suite is triggered from the UI.
    SYNC_SCHEDULE: 'off',
    CREDENTIAL_ENCRYPTION_KEY: testEncryptionKey,
    // OAuth callbacks stay off; nothing in the suite installs a real store.
    API_PUBLIC_URL: '',
    SHOPIFY_OAUTH_PUBLIC_URL: '',
    E2E_BLOCKED_OUTBOUND_LOG: blockedOutboundLog,
    ...overrides,
  };
}
