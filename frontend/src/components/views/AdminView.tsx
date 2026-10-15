import { useState } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { ShieldCheck, User as UserIcon } from 'lucide-react';
import { GET_CLIENTS, SET_CLIENT_MEMBERSHIP } from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import type { Client } from '../../types';
import { cn } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';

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
      {/* Your session */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base font-semibold">Your session</CardTitle>
          <CardDescription>Who you are signed in as and what that role can do.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="font-mono text-sm">{user?.email ?? 'Unauthenticated'}</span>
            <Badge variant={isAdmin ? 'default' : 'secondary'}>{user?.role ?? 'None'}</Badge>
            <span className="text-xs text-muted-foreground">
              User ID <code className="font-mono">{user?.id ?? 'None'}</code>
            </span>
          </div>
          <Separator />
          <div className="space-y-2 text-sm">
            <div className="flex items-start gap-2">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <p>
                <span className="font-medium">Admin</span>{' '}
                <span className="text-muted-foreground">
                  — can create clients, connect integrations, and manage client memberships.
                </span>
              </p>
            </div>
            <div className="flex items-start gap-2">
              <UserIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <p>
                <span className="font-medium">User</span>{' '}
                <span className="text-muted-foreground">
                  — read-only access, limited to the client accounts assigned to them.
                </span>
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Switch identity */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base font-semibold">Switch identity</CardTitle>
          <CardDescription>Sign in as a demo account to test role-scoped queries.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-col gap-3 sm:flex-row">
            <Button
              variant="outline"
              className="justify-between sm:flex-1"
              onClick={() => loginDemo('admin')}
              disabled={isAdmin}
            >
              <span>Switch to admin</span>
              <span className="font-mono text-xs text-muted-foreground">admin@example.com</span>
            </Button>
            <Button
              variant="outline"
              className="justify-between sm:flex-1"
              onClick={() => loginDemo('user')}
              disabled={!isAdmin}
            >
              <span>Switch to user</span>
              <span className="font-mono text-xs text-muted-foreground">user@example.com</span>
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {isAdmin
              ? 'Currently signed in as an administrator.'
              : 'Currently signed in as a restricted user.'}
          </p>
        </CardContent>
      </Card>

      {/* Client memberships */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base font-semibold">Client memberships</CardTitle>
          <CardDescription>Grant or revoke a user's access to a client account.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="membership-user">User ID</Label>
              <Input
                id="membership-user"
                placeholder="e.g. cmurd0huh..."
                value={targetUserId}
                onChange={(e) => setTargetUserId(e.target.value)}
              />
            </div>
            <div className="space-y-2">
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

          <div className="flex flex-col gap-3 sm:flex-row">
            <Button onClick={() => handleAssign(true)} disabled={!isAdmin} className="sm:flex-1">
              Grant access
            </Button>
            <Button
              variant="destructive"
              onClick={() => handleAssign(false)}
              disabled={!isAdmin}
              className="sm:flex-1"
            >
              Revoke access
            </Button>
          </div>

          {!isAdmin && (
            <p className="text-xs text-muted-foreground">
              Only administrators can change memberships.
            </p>
          )}

          {membershipStatus && (
            <p className={cn('text-sm', statusIsError ? 'text-destructive' : 'text-success')}>
              {membershipStatus}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
