import { useState } from 'react';

/**
 * State remembered in this browser's localStorage under `key`, stored as JSON. `parse` receives the stored value
 * (undefined when missing or unreadable) and returns a valid value, so a stale or hand-edited entry cannot break the page.
 */
export function useStoredState<T>(key: string, parse: (stored: unknown) => T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = globalThis.localStorage?.getItem(key);
      return parse(raw == null ? undefined : JSON.parse(raw));
    } catch (err) {
      console.warn(`Ignoring unreadable saved setting ${key}`, err);
      return parse(undefined);
    }
  });
  const store = (next: T) => {
    setValue(next);
    try {
      globalThis.localStorage?.setItem(key, JSON.stringify(next));
    } catch (err) {
      // Storage can be full or blocked; the choice still applies for this visit.
      console.warn(`Could not save setting ${key}`, err);
    }
  };
  return [value, store];
}
