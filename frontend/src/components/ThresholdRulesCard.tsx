import type { CSSProperties } from 'react';
import type { ThresholdRules } from '@/types';
import { formatCurrency } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';

interface ThresholdRulesCardProps {
  rules: ThresholdRules;
  onChangeRules: (rules: ThresholdRules) => void;
}

type RuleKey = keyof ThresholdRules;

interface RuleDefinition {
  key: RuleKey;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  help: string;
}

const RULES: RuleDefinition[] = [
  {
    key: 'roasDrop',
    label: 'ROAS drop',
    min: 10,
    max: 50,
    step: 5,
    format: (value) => `${value}%`,
    help: 'Triggers action if 7-day blended ROAS falls by more than this.',
  },
  {
    key: 'cpaCeiling',
    label: 'CPA ceiling',
    min: 15,
    max: 90,
    step: 5,
    format: (value) => formatCurrency(value),
    help: 'Triggers a critical alert when a client CPA breaches this ceiling.',
  },
  {
    key: 'stockDays',
    label: 'Stock warning',
    min: 5,
    max: 30,
    step: 1,
    format: (value) => `${value}d`,
    help: 'Flags a client when its top SKU runs out in fewer than this many days.',
  },
];

function rangePct(value: number, min: number, max: number): string {
  if (max <= min) return '0%';
  return `${((value - min) / (max - min)) * 100}%`;
}

function rangeStyle(value: number, min: number, max: number): CSSProperties {
  return { '--range-pct': rangePct(value, min, max) } as CSSProperties;
}

export function ThresholdRulesCard({ rules, onChangeRules }: ThresholdRulesCardProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Thresholds</CardTitle>
        <CardDescription>
          Adjust alert sensitivity; changes re-evaluate every client immediately.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {RULES.map((rule) => {
          const value = rules[rule.key];
          return (
            <div key={rule.key} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={`rule-${rule.key}`}>{rule.label}</Label>
                <Badge variant="secondary" className="font-mono tabular-nums">
                  {rule.format(value)}
                </Badge>
              </div>
              <input
                id={`rule-${rule.key}`}
                type="range"
                min={rule.min}
                max={rule.max}
                step={rule.step}
                value={value}
                onChange={(event) =>
                  onChangeRules({ ...rules, [rule.key]: Number(event.target.value) })
                }
                style={rangeStyle(value, rule.min, rule.max)}
                className="threshold-range"
              />
              <div className="flex justify-between text-xs text-muted-foreground">
                <span className="font-mono tabular-nums">{rule.format(rule.min)}</span>
                <span className="font-mono tabular-nums">{rule.format(rule.max)}</span>
              </div>
              <p className="text-xs text-muted-foreground">{rule.help}</p>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
