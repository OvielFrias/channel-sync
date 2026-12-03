import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useFollowedPages } from './paged-query';

interface Row { id: string }

describe('useFollowedPages', () => {
  it('follows pages until a short one and keeps them in order', async () => {
    const pages: Record<string, Row[]> = {
      a: [{ id: 'a' }, { id: 'b' }],
      b: [{ id: 'c' }, { id: 'd' }],
      d: [{ id: 'e' }],
    };
    const fetchPage = vi.fn(async (after: string) => pages[after] ?? []);
    const { result } = renderHook(() => useFollowedPages<Row>({
      enabled: true,
      resetKey: 'range-1',
      firstPage: pages.a,
      pageSize: 2,
      cursorOf: (row) => row.id,
      fetchPage,
    }));

    await waitFor(() => expect(result.current.loading).toBe(false));
    await waitFor(() => expect(result.current.rows.map((row) => row.id)).toEqual(['a', 'b', 'c', 'd', 'e']));
    expect(fetchPage.mock.calls.map(([after]) => after)).toEqual(['b', 'd']);
  });

  it('does not page when the first page is already the whole list', async () => {
    const fetchPage = vi.fn(async () => []);
    const { result } = renderHook(() => useFollowedPages<Row>({
      enabled: true,
      resetKey: 'range-1',
      firstPage: [{ id: 'only' }],
      pageSize: 2,
      cursorOf: (row) => row.id,
      fetchPage,
    }));

    await waitFor(() => expect(result.current.rows).toEqual([{ id: 'only' }]));
    expect(fetchPage).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
  });

  it('reports a failed page without losing the ones that loaded', async () => {
    const fetchPage = vi.fn(async () => { throw new Error('network down'); });
    const { result } = renderHook(() => useFollowedPages<Row>({
      enabled: true,
      resetKey: 'range-1',
      firstPage: [{ id: 'a' }, { id: 'b' }],
      pageSize: 2,
      cursorOf: (row) => row.id,
      fetchPage,
    }));

    await waitFor(() => expect(result.current.error?.message).toBe('network down'));
    expect(result.current.rows.map((row) => row.id)).toEqual(['a', 'b']);
  });

  it('restarts the walk for a new range instead of appending to the old one', async () => {
    const fetchPage = vi.fn(async (after: string) => (after === 'b' ? [{ id: 'c' }] : [{ id: 'z' }]));
    const { result, rerender } = renderHook(
      ({ key, first }: { key: string; first: Row[] }) => useFollowedPages<Row>({
        enabled: true,
        resetKey: key,
        firstPage: first,
        pageSize: 2,
        cursorOf: (row) => row.id,
        fetchPage,
      }),
      { initialProps: { key: 'range-1', first: [{ id: 'a' }, { id: 'b' }] } as { key: string; first: Row[] } },
    );
    await waitFor(() => expect(result.current.rows.map((row) => row.id)).toEqual(['a', 'b', 'c']));

    rerender({ key: 'range-2', first: [{ id: 'y' }, { id: 'z' }] });
    await waitFor(() => expect(result.current.rows.map((row) => row.id)).toEqual(['y', 'z']));
  });

  it('can be restarted so a refetch walks again', async () => {
    const fetchPage = vi.fn(async () => []);
    const { result } = renderHook(() => useFollowedPages<Row>({
      enabled: true,
      resetKey: 'range-1',
      firstPage: [{ id: 'a' }],
      pageSize: 2,
      cursorOf: (row) => row.id,
      fetchPage,
    }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.restart());
    expect(result.current.rows).toEqual([{ id: 'a' }]);
    expect(result.current.error).toBeUndefined();
  });
});
