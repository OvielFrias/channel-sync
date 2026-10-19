import { describe, expect, it } from 'vitest';
import { ROUTES, validateSafeNextPath } from './routes';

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
