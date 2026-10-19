import { useSyncExternalStore } from "react";

const NAVIGATE_EVENT = "channel-sync:navigate";

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  window.addEventListener(NAVIGATE_EVENT, listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
    window.removeEventListener(NAVIGATE_EVENT, listener);
  };
}

function getSnapshot() {
  return window.location.pathname;
}

function applyHistoryUrl(to: string, replace: boolean) {
  const target = new URL(to, window.location.origin);
  const next = `${target.pathname}${target.search}${target.hash}`;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (current === next) return;
  if (replace) {
    window.history.replaceState({}, "", next);
  } else {
    window.history.pushState({}, "", next);
  }
}

/** Imperatively navigate to a path: pushState + notify listeners + scroll to top. */
export function navigate(to: string) {
  applyHistoryUrl(to, false);
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
  window.scrollTo({ top: 0 });
}

/** Replace the current history entry (for auth redirects). */
export function replaceNavigate(to: string) {
  applyHistoryUrl(to, true);
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
}

/** Current location as `{ path, segments }`, updated on popstate and `navigate()` calls. */
export function useRoute() {
  const path = useSyncExternalStore(subscribe, getSnapshot);
  return { path, segments: path.split("/").filter(Boolean) };
}
