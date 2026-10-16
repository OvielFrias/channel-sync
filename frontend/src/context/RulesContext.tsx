import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { ThresholdRules } from '@/types';

const DEFAULT_RULES: ThresholdRules = {
  roasDrop: 20,
  cpaCeiling: 35,
  stockDays: 14,
};

interface RulesContextValue {
  rules: ThresholdRules;
  setRules: (rules: ThresholdRules) => void;
}

const RulesContext = createContext<RulesContextValue | null>(null);

export function RulesProvider({ children }: { children: ReactNode }) {
  const [rules, setRules] = useState<ThresholdRules>(DEFAULT_RULES);
  const value = useMemo(() => ({ rules, setRules }), [rules]);
  return <RulesContext.Provider value={value}>{children}</RulesContext.Provider>;
}

export function useRules() {
  const context = useContext(RulesContext);
  if (!context) {
    throw new Error('useRules must be used within a RulesProvider');
  }
  return context;
}
