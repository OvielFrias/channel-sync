import type { Client, HealthStatus, ThresholdRules } from '@/types';
import { formatCurrency } from '@/lib/utils';

export interface ClientHealth {
  client: Client;
  status: HealthStatus;
  roas: number;
  cpa: number;
  spend: number;
  revenue: number;
  stockDays: number;
  note: string;
  breaches: { roas: boolean; cpa: boolean; stock: boolean };
  reasons: string[];
}

// Deterministic simulated health per client so every screen agrees on the story.
export function evaluateClients(clients: Client[], rules: ThresholdRules): ClientHealth[] {
  return clients.map((client, idx) => {
    let spend = 3100;
    let revenue = 10700;
    let cpa = 21.5;
    let stockDays = 22;
    let note = 'Strong blended performance. ROAS stable across Facebook & Instagram.';

    if (client.name.includes('Move Fwd') || idx === 0) {
      spend = 4200;
      revenue = 7644; // ROAS 1.82x
      cpa = 42.1;
      note = 'CPA elevated. Meta ad fatigue detected in conversion campaigns.';
    } else if (client.name.includes('Keto') || idx === 2) {
      spend = 5200;
      revenue = 15080; // ROAS 2.90x
      cpa = 18.2;
      stockDays = 6;
      note = 'High catalog sales return. Top SKU low stock (6 days runway).';
    }

    const roas = spend > 0 ? Number((revenue / spend).toFixed(2)) : 0;
    const breaches = {
      roas: roas < 2.0,
      cpa: cpa > rules.cpaCeiling,
      stock: stockDays < rules.stockDays,
    };
    const status: HealthStatus =
      breaches.roas || breaches.cpa ? 'bad' : breaches.stock ? 'warn' : 'stable';

    const reasons: string[] = [];
    if (breaches.roas) reasons.push(`ROAS ${roas}x is below the 2.0x floor`);
    if (breaches.cpa) {
      reasons.push(`CPA ${formatCurrency(cpa, 2)} is above your ${formatCurrency(rules.cpaCeiling)} ceiling`);
    }
    if (breaches.stock) {
      reasons.push(
        `Top SKU runs out in ${stockDays} day${stockDays === 1 ? '' : 's'} (alert at ${rules.stockDays})`,
      );
    }

    return { client, status, roas, cpa, spend, revenue, stockDays, note, breaches, reasons };
  });
}
