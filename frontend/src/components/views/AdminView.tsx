import { useState } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { GET_CLIENTS, GET_USERS, SET_CLIENT_MEMBERSHIP } from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import { useOrganization } from '../../context/OrganizationContext';
import type { Client } from '../../types';
import { cn } from '@/lib/utils';
import { PageBody } from '@/components/ui/page-layout';
import { Section } from '@/components/ui/section';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

/** Row from the admin-only `users` query: who exists and which clients they can open. */
interface DirectoryUser {
  id: string;
  email: string;
  role: 'USER' | 'ADMIN';
  clientIds: string[];
}

function DefRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-baseline gap-2 py-2 first:pt-0 last:pb-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-right text-sm [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}

export function AdminView() {
  const { user, isAdmin, loginDemo } = useAuth();
  const [targetUserId, setTargetUserId] = useState('');
  const [selectedClientId, setSelectedClientId] = useState('');
  const [membershipStatus, setMembershipStatus] = useState<string | null>(null);

  const { organizationId, loading: organizationLoading } = useOrganization();
  const { data: clientsData, loading: clientsLoading, error: clientsError, refetch: refetchClients } = useQuery<{ clients: Client[] }>(GET_CLIENTS, {
    variables: { organizationId },
    skip: organizationLoading,
  });
  const { data: usersData, loading: usersLoading, error: usersError, refetch: refetchUsers } = useQuery<{ users: DirectoryUser[] }>(GET_USERS, {
    skip: !isAdmin,
  });
  const clients = clientsData?.clients ?? [];
  const users = usersData?.users ?? [];
  const membersOf = (clientId: string) => users.filter((entry) => entry.clientIds.includes(clientId));

  const [setMembership] = useMutation(SET_CLIENT_MEMBERSHIP);

  const updateMembership = async (clientId: string, userId: string, assigned: boolean) => {
    try {
      setMembershipStatus('Updating membership…');
      await setMembership({ variables: { clientId, userId, assigned } });
      setMembershipStatus(`${assigned ? 'Granted' : 'Revoked'} access for ${users.find((entry) => entry.id === userId)?.email ?? 'the user'}.`);
      await Promise.all([refetchClients(), refetchUsers()]);
      setTimeout(() => setMembershipStatus(null), 4000);
    } catch (err: any) {
      setMembershipStatus(`Failed: ${err.message}`);
    }
  };

  const handleAssign = async (assigned: boolean) => {
    if (!targetUserId || !selectedClientId) {
      setMembershipStatus('Select a user and a client first.');
      return;
    }
    await updateMembership(selectedClientId, targetUserId, assigned);
  };

  const statusIsError =
    membershipStatus?.startsWith('Failed') || membershipStatus?.startsWith('Select');

  return (
    <PageBody
      aside={
        <>
          <Section title="Your session" description="Signed-in identity and role capabilities.">
            <dl className="divide-y">
              <DefRow label="Email" value={user?.email ?? 'Unauthenticated'} />
              <DefRow label="Role" value={user?.role ?? 'None'} />
              <DefRow label="User ID" value={user?.id ?? 'None'} />
            </dl>
            <p className="mt-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">Admin</span> — create clients, integrations,
              memberships. <span className="font-medium text-foreground">User</span> — read-only on assigned
              clients.
            </p>
          </Section>

          {import.meta.env.DEV && (
            <Section title="Switch identity" description="Sign in as a demo account to test role-scoped queries.">
              <div className="flex flex-col gap-2">
                <Button
                  variant="outline"
                  className="h-auto min-h-9 flex-wrap justify-between gap-x-2 whitespace-normal py-2 text-left"
                  onClick={() => loginDemo('admin')}
                  disabled={isAdmin}
                >
                  <span>Switch to admin</span>
                  <span className="font-mono text-xs font-normal text-muted-foreground">admin@example.com</span>
                </Button>
                <Button
                  variant="outline"
                  className="h-auto min-h-9 flex-wrap justify-between gap-x-2 whitespace-normal py-2 text-left"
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
          )}
        </>
      }
    >
      <Section
        title="Client memberships"
        description="Grant or revoke a user's access to a client account."
      >
        {usersError && <p role="alert" className="mb-3 text-sm text-destructive">The user directory could not be loaded.</p>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="membership-user">User</Label>
            <Select
              id="membership-user"
              value={targetUserId}
              onChange={(e) => setTargetUserId(e.target.value)}
              disabled={!isAdmin || usersLoading || !!usersError}
            >
              <option value="">{usersLoading ? 'Loading users…' : 'Select user…'}</option>
              {users.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.email}
                  {entry.role === 'ADMIN' ? ' (admin)' : ''}
                </option>
              ))}
            </Select>
          </div>
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="membership-client">Client</Label>
            <Select
              id="membership-client"
              value={selectedClientId}
              onChange={(e) => setSelectedClientId(e.target.value)}
              disabled={!isAdmin || organizationLoading || clientsLoading || !!clientsError}
            >
              <option value="">Select client…</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => handleAssign(true)} disabled={!isAdmin || !targetUserId || !selectedClientId}>
            Grant access
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="text-destructive hover:text-destructive"
            onClick={() => handleAssign(false)}
            disabled={!isAdmin || !targetUserId || !selectedClientId}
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
          <p role={statusIsError ? 'alert' : 'status'} className={cn('mt-3 text-sm [overflow-wrap:anywhere]', statusIsError ? 'text-destructive' : 'text-success')}>
            {membershipStatus}
          </p>
        )}
      </Section>

      <Section
        title="Client accounts"
        description="Members listed under each client can open it."
        action={clientsData && <span className="text-xs text-muted-foreground">{clients.length} {clients.length === 1 ? 'client' : 'clients'}</span>}
        fill
      >
        {clientsError ? (
          <p role="alert" className="text-sm text-destructive">Client accounts could not be loaded.</p>
        ) : (organizationLoading || clientsLoading) && !clientsData ? (
          <Skeleton className="h-16 w-full" />
        ) : clients.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">No client accounts yet.</p>
        ) : (
          <ul className="divide-y">
            {clients.map((c) => {
              const members = membersOf(c.id);
              return (
                <li key={c.id} className="py-2.5 first:pt-0 last:pb-0">
                  <div className="flex items-baseline justify-between gap-4">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium" title={c.id}>
                      {c.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {isAdmin && !usersLoading && !usersError && (members.length === 1 ? '1 member' : `${members.length} members`)}
                    </span>
                  </div>
                  {members.length === 0 ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {!isAdmin ? 'Only administrators can see members.'
                        : usersLoading ? 'Loading members…'
                        : usersError ? 'Member details are unavailable.'
                        : 'No members. Grant access above.'}
                    </p>
                  ) : (
                    <ul className="mt-1 space-y-1">
                      {members.map((entry) => (
                        <li key={entry.id} className="flex items-center justify-between gap-3">
                          <span className="min-w-0 truncate text-xs text-muted-foreground" title={entry.id}>
                            {entry.email}
                            {entry.role === 'ADMIN' ? ' · admin' : ''}
                          </span>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 shrink-0 px-2 text-xs text-destructive hover:text-destructive"
                            onClick={() => void updateMembership(c.id, entry.id, false)}
                            disabled={!isAdmin}
                            aria-label={`Revoke ${entry.email} from ${c.name}`}
                          >
                            Revoke
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </PageBody>
  );
}
