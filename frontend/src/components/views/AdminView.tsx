import { useState } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { GET_CLIENTS, SET_CLIENT_MEMBERSHIP } from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import type { Client } from '../../types';
import { cn } from '@/lib/utils';
import { Section } from '@/components/ui/section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';

function DefRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-6 py-2.5 first:pt-0 last:pb-0">
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right text-sm font-mono">{value}</span>
    </div>
  );
}

export function AdminView() {
  const { user, isAdmin, loginDemo } = useAuth();
  const [targetUserId, setTargetUserId] = useState('');
  const [selectedClientId, setSelectedClientId] = useState('');
  const [membershipStatus, setMembershipStatus] = useState<string | null>(null);

  const { data: clientsData, refetch: refetchClients } = useQuery<{ clients: Client[] }>(GET_CLIENTS);
  const clients = clientsData?.clients ?? [];

  const [setMembership] = useMutation(SET_CLIENT_MEMBERSHIP);

  const handleAssign = async (assigned: boolean) => {
    if (!targetUserId || !selectedClientId) {
      setMembershipStatus('Please enter a User ID and select a client.');
      return;
    }
    try {
      setMembershipStatus('Updating membership...');
      await setMembership({
        variables: { clientId: selectedClientId, userId: targetUserId, assigned },
      });
      setMembershipStatus(`Successfully ${assigned ? 'granted' : 'revoked'} access.`);
      refetchClients();
      setTimeout(() => setMembershipStatus(null), 4000);
    } catch (err: any) {
      setMembershipStatus(`Failed: ${err.message}`);
    }
  };

  const statusIsError =
    membershipStatus?.startsWith('Failed') || membershipStatus?.startsWith('Please');

  return (
    <div className="space-y-6">
      <Section title="Your session" description="Who you are signed in as and what that role can do.">
        <div className="divide-y">
          <DefRow label="Email" value={user?.email ?? 'Unauthenticated'} />
          <DefRow label="Role" value={user?.role ?? 'None'} />
          <DefRow label="User ID" value={user?.id ?? 'None'} />
        </div>
        <div className="mt-4 space-y-1.5 text-sm">
          <p>
            <span className="font-medium">Admin</span>{' '}
            <span className="text-muted-foreground">
              — can create clients, connect integrations, and manage client memberships.
            </span>
          </p>
          <p>
            <span className="font-medium">User</span>{' '}
            <span className="text-muted-foreground">
              — read-only access, limited to the client accounts assigned to them.
            </span>
          </p>
        </div>
      </Section>

      <Section title="Switch identity" description="Sign in as a demo account to test role-scoped queries.">
        <div className="flex flex-col gap-3 sm:flex-row">
          <Button
            variant="outline"
            className="justify-between sm:flex-1"
            onClick={() => loginDemo('admin')}
            disabled={isAdmin}
          >
            <span>Switch to admin</span>
            <span className="font-mono text-xs font-normal text-muted-foreground">admin@example.com</span>
          </Button>
          <Button
            variant="outline"
            className="justify-between sm:flex-1"
            onClick={() => loginDemo('user')}
            disabled={!isAdmin}
          >
            <span>Switch to user</span>
            <span className="font-mono text-xs font-normal text-muted-foreground">user@example.com</span>
          </Button>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          {isAdmin
            ? 'Currently signed in as an administrator.'
            : 'Currently signed in as a restricted user.'}
        </p>
      </Section>

      <Section
        title="Client memberships"
        description="Grant or revoke a user's access to a client account."
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="membership-user">User ID</Label>
            <Input
              id="membership-user"
              placeholder="e.g. cmurd0huh..."
              value={targetUserId}
              onChange={(e) => setTargetUserId(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="membership-client">Client</Label>
            <Select
              id="membership-client"
              value={selectedClientId}
              onChange={(e) => setSelectedClientId(e.target.value)}
            >
              <option value="">Select client...</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.id})
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div className="mt-4">
          <Button size="sm" onClick={() => handleAssign(true)} disabled={!isAdmin}>
            Grant access
          </Button>
          <Button
            size="sm"
            variant="destructive"
            onClick={() => handleAssign(false)}
            disabled={!isAdmin}
            className="ml-2"
          >
            Revoke access
          </Button>
        </div>

        {!isAdmin && (
          <p className="mt-3 text-xs text-muted-foreground">
            Only administrators can change memberships.
          </p>
        )}

        {membershipStatus && (
          <p className={cn('mt-3 text-sm', statusIsError ? 'text-destructive' : 'text-success')}>
            {membershipStatus}
          </p>
        )}
      </Section>
    </div>
  );
}
