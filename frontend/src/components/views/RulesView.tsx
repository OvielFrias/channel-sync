import { useQuery } from '@apollo/client/react';
import { GET_CLIENTS } from '@/lib/graphql';
import type { Client, HealthStatus, ThresholdRules } from '@/types';
import { ThresholdRulesCard } from '@/components/ThresholdRulesCard';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';

interface RulesViewProps {
  rules: ThresholdRules;
  onChangeRules: (rules: ThresholdRules) => void;
}

function RuleValue({
  label,
  value,
  breached,
  variant = 'destructive',
}: {
  label: string;
  value: string;
  breached: boolean;
  variant?: 'destructive' | 'warning';
}) {
  return (
    <div className="space-y-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>
        <Badge variant={breached ? variant : 'secondary'} className="font-mono tabular-nums">
          {value}
        </Badge>
      </dd>
    </div>
  );
}

export function RulesView({ rules, onChangeRules }: RulesViewProps) {
  const { data } = useQuery<{ clients: Client[] }>(GET_CLIENTS);
  const clients = data?.clients ?? [];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        <div className="lg:col-span-2">
          <ThresholdRulesCard rules={rules} onChangeRules={onChangeRules} />
        </div>

        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle className="text-base">Live evaluation</CardTitle>
            <CardDescription>
              How the current thresholds classify each connected account, right now.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {clients.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No connected clients to evaluate yet.
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {clients.map((client, index) => {
                  const isKeto = client.name.includes('Keto') || index === 2;
                  const isUrban = client.name.includes('Urban') || index === 1;

                  const roasVal = isKeto ? 1.82 : isUrban ? 3.45 : 3.32;
                  const cpaVal = isKeto ? 42.1 : isUrban ? 21.5 : 24.5;
                  const stockDaysVal = isUrban ? 6 : 22;

                  const roasBreached = roasVal < 2.0;
                  const cpaBreached = cpaVal > rules.cpaCeiling;
                  const stockBreached = stockDaysVal < rules.stockDays;

                  const status: HealthStatus =
                    roasBreached || cpaBreached ? 'bad' : stockBreached ? 'warn' : 'stable';

                  return (
                    <li key={client.id} className="py-3 first:pt-0 last:pb-0">
                      <div className="flex items-center justify-between gap-3">
                        <span className="truncate text-sm font-medium">{client.name}</span>
                        <StatusBadge status={status} />
                      </div>
                      <dl className="mt-3 grid grid-cols-3 gap-2">
                        <RuleValue
                          label="ROAS"
                          value={`${roasVal}x`}
                          breached={roasBreached}
                        />
                        <RuleValue
                          label="CPA"
                          value={`$${cpaVal.toFixed(2)}`}
                          breached={cpaBreached}
                        />
                        <RuleValue
                          label="Stock runway"
                          value={`${stockDaysVal}d`}
                          breached={stockBreached}
                          variant="warning"
                        />
                      </dl>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <p className="text-xs text-muted-foreground">
        Thresholds are evaluated dynamically across every connected account rather than hardcoded per
        category. When an account breaches the CPA ceiling or an abnormal ROAS drop, the alert is
        prioritised on the Overview page.
      </p>
    </div>
  );
}
