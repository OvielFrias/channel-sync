import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACCESS_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  invalidateSession,
  onSessionEvent,
  refreshSession,
  resetSessionForTests,
} from './session';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('refreshSession', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSessionForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'locks');
  });

  it('refreshes once for concurrent callers and stores the rotated tokens', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'expired-access');
    localStorage.setItem(REFRESH_TOKEN_KEY, 'refresh-1');
    let refreshes = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let lockEntries = 0;
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: (_name: string, callback: () => Promise<unknown>) => {
          lockEntries += 1;
          return callback();
        },
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => {
      refreshes += 1;
      await gate;
      return json({ data: { refresh: { accessToken: 'access-2', refreshToken: 'refresh-2' } } });
    }));

    const pending = Promise.all([refreshSession('expired-access'), refreshSession('expired-access')]);
    await vi.waitFor(() => expect(refreshes).toBe(1));
    release();
    await expect(pending).resolves.toEqual([true, true]);
    expect(refreshes).toBe(1);
    expect(lockEntries).toBe(1);
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe('access-2');
    expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBe('refresh-2');
  });

  it('reads the latest refresh token inside the cross-tab lock', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'expired-access');
    localStorage.setItem(REFRESH_TOKEN_KEY, 'stale-refresh');
    let sent = '';
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: (_name: string, callback: () => Promise<unknown>) => {
          localStorage.setItem(REFRESH_TOKEN_KEY, 'latest-refresh');
          return callback();
        },
      },
    });
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body)).variables.refreshToken;
      return json({ data: { refresh: { accessToken: 'access-2', refreshToken: 'refresh-3' } } });
    }));

    await expect(refreshSession('expired-access')).resolves.toBe(true);
    expect(sent).toBe('latest-refresh');
  });

  it('skips refresh when another tab already rotated the access token', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'expired-access');
    localStorage.setItem(REFRESH_TOKEN_KEY, 'refresh-1');
    const fetchMock = vi.fn();
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: (_name: string, callback: () => Promise<unknown>) => {
          localStorage.setItem(ACCESS_TOKEN_KEY, 'rotated-access');
          localStorage.setItem(REFRESH_TOKEN_KEY, 'rotated-refresh');
          return callback();
        },
      },
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(refreshSession('expired-access')).resolves.toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe('rotated-access');
  });

  it('clears tokens and reports expiry when refresh is rejected', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'expired-access');
    localStorage.setItem(REFRESH_TOKEN_KEY, 'refresh-1');
    const events: string[] = [];
    onSessionEvent((event) => events.push(event));
    vi.stubGlobal('fetch', vi.fn(async () => json({
      errors: [{ message: 'Invalid refresh token', extensions: { code: 'UNAUTHENTICATED' } }],
    })));

    await expect(refreshSession('expired-access')).resolves.toBe(false);
    expect(events).toEqual(['expired']);
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
    expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBeNull();
  });

  it('discards a refresh that resolves after logout', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'old-access');
    localStorage.setItem(REFRESH_TOKEN_KEY, 'old-refresh');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal('fetch', vi.fn(async () => {
      await gate;
      return json({ data: { refresh: { accessToken: 'new-access', refreshToken: 'new-refresh' } } });
    }));

    const pending = refreshSession('old-access');
    expect(invalidateSession()).toBe('old-refresh');
    release();
    await expect(pending).resolves.toBe(false);
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
    expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBeNull();
  });

  it('does not mark the session expired when refresh fails after logout', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'old-access');
    localStorage.setItem(REFRESH_TOKEN_KEY, 'old-refresh');
    const events: string[] = [];
    onSessionEvent((event) => events.push(event));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal('fetch', vi.fn(async () => {
      await gate;
      return json({ errors: [{ message: 'Invalid refresh token', extensions: { code: 'UNAUTHENTICATED' } }] });
    }));

    const pending = refreshSession('old-access');
    invalidateSession();
    release();
    await expect(pending).resolves.toBe(false);
    expect(events).toEqual([]);
    expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBeNull();
  });
});
