import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface FollowedPages<Row> {
  /** The first page plus every page followed from it, in server order. */
  rows: Row[];
  loading: boolean;
  error?: Error;
  /** Drops the followed pages so a refetch starts the walk again from its first page. */
  restart: () => void;
}

/**
 * Follows a keyset-paginated list to its end. The server answers `pageSize` rows per call and the
 * caller walks on from the last row's cursor; a short page ends the walk.
 *
 * `firstPage` is the query's own first page, so the walk only starts once it has loaded. The walk
 * restarts when `resetKey` changes (a new range, a new organization) and is dropped when a newer one
 * starts, so a slow earlier walk can never append rows to a different list.
 */
export function useFollowedPages<Row>(params: {
  enabled: boolean;
  resetKey: string;
  firstPage: Row[] | undefined;
  pageSize: number;
  cursorOf: (row: Row) => string | undefined;
  fetchPage: (after: string) => Promise<Row[]>;
}): FollowedPages<Row> {
  const { enabled, resetKey, firstPage, pageSize } = params;
  // The callbacks are usually fresh closures each render; keep the latest ones without restarting
  // the walk, and let the effect depend only on what identifies the list itself.
  const fetchPageRef = useRef(params.fetchPage);
  fetchPageRef.current = params.fetchPage;
  const cursorOfRef = useRef(params.cursorOf);
  cursorOfRef.current = params.cursorOf;

  const [more, setMore] = useState<{ key: string; rows: Row[] }>({ key: '', rows: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | undefined>(undefined);
  const walked = useRef<string | null>(null);

  // The first page is often a fresh array on every render, so the effect depends on what identifies
  // it rather than on the array itself. That keeps a re-render from starting a second walk.
  const firstPageCount = firstPage?.length ?? 0;
  const firstPageLast = firstPageCount > 0 ? cursorOfRef.current(firstPage![firstPageCount - 1]!) : undefined;

  useEffect(() => {
    if (!enabled || !firstPage) return;
    // A page that is not full is the whole list: nothing to follow.
    if (firstPageCount < pageSize) {
      walked.current = null;
      // Only write when it would change, because a new empty object each render would loop.
      setMore(previous => (previous.key === resetKey && previous.rows.length === 0 ? previous : { key: resetKey, rows: [] }));
      setError(previous => (previous === undefined ? previous : undefined));
      setLoading(previous => (previous ? false : previous));
      return;
    }
    if (walked.current === resetKey) return;
    walked.current = resetKey;
    let cancelled = false;
    setLoading(true);
    setError(undefined);
    void (async () => {
      const rows: Row[] = [];
      try {
        let after = firstPageLast;
        // A guard bounds a server that never shortens its pages; a short page always ends the walk.
        for (let guard = 0; after && guard < 200; guard++) {
          const next = await fetchPageRef.current(after);
          if (cancelled) return;
          rows.push(...next);
          setMore({ key: resetKey, rows: [...rows] });
          if (next.length < pageSize) break;
          after = cursorOfRef.current(next[next.length - 1]!);
        }
      } catch (failure) {
        if (!cancelled) setError(failure instanceof Error ? failure : new Error(String(failure)));
      } finally {
        if (!cancelled) setLoading(false);
        if (walked.current === resetKey) walked.current = null;
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the walk is identified by its key and cursor
  }, [enabled, resetKey, firstPageCount, firstPageLast, pageSize]);

  const rows = useMemo(() => {
    const head = firstPage ?? [];
    const tail = more.key === resetKey ? more.rows : [];
    return tail.length > 0 ? [...head, ...tail] : head;
  }, [firstPage, more, resetKey]);

  const restart = useCallback(() => {
    walked.current = null;
    setMore(previous => (previous.rows.length === 0 ? previous : { key: '', rows: [] }));
    setError(undefined);
  }, []);

  return { rows, loading, error, restart };
}
