import { useQuery } from '@apollo/client/react';
import { GET_CLIENTS } from '@/lib/graphql';
import { PageHeader } from '@/components/ui/page-header';
import type { Client } from '@/types';

interface ClientDetailViewProps {
  clientId: string;
}

export function ClientDetailView({ clientId }: ClientDetailViewProps) {
  const { data, loading } = useQuery<{ clients: Client[] }>(GET_CLIENTS);
  const client = data?.clients.find((c) => c.id === clientId);

  return (
    <div className="space-y-8">
      <PageHeader
        back={{ href: '/clients', label: 'Clients' }}
        title={client?.name ?? (loading ? 'Loading…' : 'Client not found')}
        description={client ? `Reporting timezone ${client.reportingTimezone}` : undefined}
      />
    </div>
  );
}
