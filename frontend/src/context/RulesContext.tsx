import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { getApolloContext, useMutation, useQuery } from '@apollo/client/react';
import type { ThresholdRules } from '@/types';
import { GET_ALERT_RULES, UPDATE_ALERT_RULES } from '@/lib/graphql';
import { useAuth } from './AuthContext';
import { useDemoMode } from './DemoModeContext';

const DEFAULT_RULES: ThresholdRules = {
  roasDrop: 20,
  merFloor: 2,
  cpaCeiling: 35,
  stockDays: 14,
};

// Sliders fire on every step; one request after the user pauses is enough.
const SAVE_DELAY_MS = 600;

export type RulesSaveState = 'idle' | 'saving' | 'saved' | 'error';

interface RulesContextValue {
  rules: ThresholdRules;
  setRules: (rules: ThresholdRules) => void;
  saveState: RulesSaveState;
  canEdit: boolean;
}

const RulesContext = createContext<RulesContextValue | null>(null);

// Read-only fallback for isolated tests or a screen mounted before Apollo; the app never uses it.
const FALLBACK: RulesContextValue = {
  rules: DEFAULT_RULES,
  setRules: () => {},
  saveState: 'idle',
  canEdit: false,
};

export function RulesProvider({ children }: { children: ReactNode }) {
  const { client } = useContext(getApolloContext());
  if (!client) return <RulesContext.Provider value={FALLBACK}>{children}</RulesContext.Provider>;
  return <ConnectedRulesProvider>{children}</ConnectedRulesProvider>;
}

function ConnectedRulesProvider({ children }: { children: ReactNode }) {
  const { isLoggedIn, isAdmin } = useAuth();
  const { on: presenting } = useDemoMode();
  // Rules are agency-wide, so only a signed-in admin outside presentation mode may change them.
  const canEdit = isLoggedIn && isAdmin && !presenting;

  const [rules, setLocalRules] = useState<ThresholdRules>(DEFAULT_RULES);
  const [saveState, setSaveState] = useState<RulesSaveState>('idle');
  const { data } = useQuery<{ alertRules: ThresholdRules }>(GET_ALERT_RULES, {
    skip: !isLoggedIn,
    fetchPolicy: 'network-only',
    errorPolicy: 'all',
  });
  const [updateRules] = useMutation<{ updateAlertRules: ThresholdRules }, { input: ThresholdRules }>(UPDATE_ALERT_RULES);

  const pending = useRef<ThresholdRules | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveSequence = useRef(0);

  // Show the saved agency rules once they arrive; until then (and on errors) the defaults stand in.
  useEffect(() => {
    if (data?.alertRules) setLocalRules(data.alertRules);
  }, [data]);

  useEffect(() => {
    if (!isLoggedIn) {
      setLocalRules(DEFAULT_RULES);
      setSaveState('idle');
    }
  }, [isLoggedIn]);

  const persist = useCallback(async () => {
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    const sequence = ++saveSequence.current;
    try {
      await updateRules({
        variables: {
          input: {
            roasDrop: next.roasDrop,
            merFloor: next.merFloor,
            cpaCeiling: next.cpaCeiling,
            stockDays: next.stockDays,
          },
        },
      });
      // A newer change may have queued while this request was in flight.
      if (sequence === saveSequence.current && !pending.current) setSaveState('saved');
    } catch {
      // Keep the local value; the page still reflects what the user chose.
      if (sequence === saveSequence.current) setSaveState('error');
    }
  }, [updateRules]);

  const setRules = useCallback(
    (next: ThresholdRules) => {
      if (!canEdit) return;
      setLocalRules(next);
      pending.current = next;
      setSaveState('saving');
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        void persist();
      }, SAVE_DELAY_MS);
    },
    [canEdit, persist],
  );

  // Losing permission (sign-out or presentation mode) cancels a queued save and drops the timer.
  useEffect(() => {
    if (canEdit) return;
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    pending.current = null;
    setSaveState('idle');
  }, [canEdit]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const value = useMemo(
    () => ({ rules, setRules, saveState, canEdit }),
    [rules, setRules, saveState, canEdit],
  );
  return <RulesContext.Provider value={value}>{children}</RulesContext.Provider>;
}

export function useRules() {
  const context = useContext(RulesContext);
  if (!context) {
    throw new Error('useRules must be used within a RulesProvider');
  }
  return context;
}
