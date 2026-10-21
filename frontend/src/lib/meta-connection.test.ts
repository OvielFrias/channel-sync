import { describe, expect, it } from 'vitest';
import { metaTokenExpiry } from './meta-connection';

const now = Date.parse('2026-10-20T12:00:00Z');
const at = (days: number) => new Date(now + days * 86_400_000).toISOString();
const connection = (expiresAt: string | null, connected = true) => ({ connected, name: 'Agency', updatedAt: null, expiresAt });

describe('metaTokenExpiry', () => {
  it('warns within 7 days of expiry and after it', () => {
    expect(metaTokenExpiry(connection(at(30)), now)).toBeNull();
    expect(metaTokenExpiry(connection(at(8)), now)).toBeNull();
    expect(metaTokenExpiry(connection(at(6)), now)).toBe('expiring');
    expect(metaTokenExpiry(connection(at(-1)), now)).toBe('expired');
  });

  it('ignores tokens without an expiry and missing connections', () => {
    expect(metaTokenExpiry(connection(null), now)).toBeNull();
    expect(metaTokenExpiry(connection(at(-1), false), now)).toBeNull();
    expect(metaTokenExpiry(undefined, now)).toBeNull();
  });
});
