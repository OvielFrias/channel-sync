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

/** Imperatively navigate to a path: pushState + notify listeners + scroll to top. */
export function navigate(to: string) {
  if (window.location.pathname !== to) {
    window.history.pushState({}, "", to);
  }
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
  window.scrollTo({ top: 0 });
}

/** Current location as `{ path, segments }`, updated on popstate and `navigate()` calls. */
export function useRoute() {
  const path = useSyncExternalStore(subscribe, getSnapshot);
  return { path, segments: path.split("/").filter(Boolean) };
}
