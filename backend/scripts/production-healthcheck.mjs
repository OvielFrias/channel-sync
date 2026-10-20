import { createClient } from '@libsql/client';

const response = await fetch(`http://127.0.0.1:${process.env.PORT ?? 4000}/`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ query: '{ __typename }' }), signal: AbortSignal.timeout(5000),
});
const result = await response.json();
if (!response.ok || result.errors || result.data?.__typename !== 'Query') throw new Error('GraphQL healthcheck failed');
const db = createClient({ url: process.env.DATABASE_URL });
try {
  await db.execute('SELECT id FROM User LIMIT 1');
  if ((await db.execute('PRAGMA journal_mode')).rows[0]?.journal_mode !== 'wal') throw new Error('SQLite WAL is not enabled');
} finally { db.close(); }
// The OAuth callback server runs only when a public URL is set (API_PUBLIC_URL, or the legacy SHOPIFY_OAUTH_PUBLIC_URL).
if (process.env.API_PUBLIC_URL || process.env.SHOPIFY_OAUTH_PUBLIC_URL) {
  const oauth = await fetch(`http://127.0.0.1:${process.env.SHOPIFY_OAUTH_PORT ?? 4001}/shopify/health`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!oauth.ok) throw new Error('OAuth callback server healthcheck failed');
}
