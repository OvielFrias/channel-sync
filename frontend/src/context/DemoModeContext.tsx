import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useApolloClient } from '@apollo/client/react';
import { DEMO_BLOCKED_EVENT, isDemoMode, storeDemoMode } from '@/lib/demoMode';

interface DemoModeContextType {
  on: boolean;
  setOn: (on: boolean) => void;
  /** True for a few seconds after presentation mode refused a change. */
  blocked: boolean;
}

// Outside the provider (isolated component tests) presentation mode reads as off.
const DemoModeContext = createContext<DemoModeContextType>({ on: false, setOn: () => {}, blocked: false });

// Per browser: the flag lives in localStorage, so it only changes the presenter's own screen.
export function DemoModeProvider({ children }: { children: ReactNode }) {
  const client = useApolloClient();
  const [on, setOnState] = useState(isDemoMode);
  const [blocked, setBlocked] = useState(false);

  const setOn = (next: boolean) => {
    storeDemoMode(next);
    setOnState(next);
    // Drop every cached answer from the other mode, then refetch what is on screen from the new source.
    client.resetStore().catch(() => {});
  };

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onBlocked = () => {
      setBlocked(true);
      clearTimeout(timer);
      timer = setTimeout(() => setBlocked(false), 4000);
    };
    window.addEventListener(DEMO_BLOCKED_EVENT, onBlocked);
    return () => { window.removeEventListener(DEMO_BLOCKED_EVENT, onBlocked); clearTimeout(timer); };
  }, []);

  return <DemoModeContext.Provider value={{ on, setOn, blocked }}>{children}</DemoModeContext.Provider>;
}

export function useDemoMode() {
  return useContext(DemoModeContext);
}
