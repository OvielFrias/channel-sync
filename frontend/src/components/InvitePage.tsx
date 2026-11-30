import { useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { useAuth } from '@/context/AuthContext';
import { useOrganization } from '@/context/OrganizationContext';
import { ACCEPT_ORGANIZATION_INVITE, GET_INVITATION, GET_ORGANIZATIONS } from '@/lib/graphql';
import { ROUTES } from '@/lib/routes';
import { replaceNavigate } from '@/lib/router';
import type { InvitationPreview } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * /invite#<token>. A new person sets a password; an existing account signs in. Either way
 * the signed-in email must be the invited one, and the link works once.
 */
export function InvitePage() {
  const token = window.location.hash.slice(1);
  const { user, isLoggedIn, login, logout, signupWithInvite, error: authError } = useAuth();
  const { select } = useOrganization();
  const { data, loading, error: lookupError, refetch } = useQuery<{ invitation: InvitationPreview | null }>(GET_INVITATION, {
    variables: { token }, skip: !token, fetchPolicy: 'network-only',
  });
  const [accept] = useMutation<{ acceptOrganizationInvite: { id: string } }>(ACCEPT_ORGANIZATION_INVITE, {
    refetchQueries: [GET_ORGANIZATIONS], awaitRefetchQueries: true,
  });
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invitation = data?.invitation;

  const join = async () => {
    const result = await accept({ variables: { token } });
    const organizationId = result.data?.acceptOrganizationInvite.id;
    if (organizationId) select(organizationId);
    replaceNavigate(ROUTES.home);
  };

  const run = (action: () => Promise<void>) => async (event?: FormEvent) => {
    event?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const submitPassword = run(async () => {
    if (!invitation) return;
    if (invitation.accountExists) {
      if (await login(invitation.email, password)) await join();
    } else if (await signupWithInvite(token, password)) {
      replaceNavigate(ROUTES.home);
    }
  });

  let body;
  if (loading) {
    body = <div role="status" aria-label="Loading invitation"><Skeleton className="h-24 w-full" /></div>;
  } else if (lookupError && !invitation) {
    body = (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-destructive">The invitation could not be loaded.</p>
        <Button variant="outline" onClick={() => void refetch().catch(() => {})}>Try again</Button>
      </div>
    );
  } else if (!invitation) {
    body = (
      <p className="text-sm text-muted-foreground">
        This invite link is invalid, expired or already used. Ask an admin of the organization for a new one.
      </p>
    );
  } else if (isLoggedIn && user?.email.toLowerCase() !== invitation.email) {
    body = (
      <div className="space-y-4 text-sm">
        <p className="[overflow-wrap:anywhere]">
          This invite is for <strong>{invitation.email}</strong>, but you are signed in as {user?.email}.
        </p>
        <Button variant="outline" className="w-full" onClick={() => void logout()}>Log out</Button>
      </div>
    );
  } else if (isLoggedIn) {
    body = (
      <Button className="h-auto min-h-9 w-full whitespace-normal [overflow-wrap:anywhere]" disabled={busy} onClick={() => void run(join)()}>
        {busy ? 'Joining…' : `Join ${invitation.organizationName}`}
      </Button>
    );
  } else {
    body = (
      <form onSubmit={submitPassword} aria-busy={busy} className="space-y-4">
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {invitation.accountExists ? 'Sign in as ' : 'Set a password for '}
          <strong className="text-foreground">{invitation.email}</strong> to join.
        </p>
        <div className="space-y-1.5">
          <Label htmlFor="invite-password">{invitation.accountExists ? 'Password' : 'New password'}</Label>
          <Input
            id="invite-password"
            type="password"
            autoComplete={invitation.accountExists ? 'current-password' : 'new-password'}
            minLength={8}
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? 'Joining…' : invitation.accountExists ? 'Sign in and join' : 'Create account and join'}
        </Button>
      </form>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-canvas px-4 py-12">
      <section className="w-full max-w-sm space-y-6 rounded-xl bg-background px-6 py-8 shadow-xs ring-1 ring-border sm:px-8">
        <div className="space-y-1 text-center">
          <h1 className="text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">
            {invitation ? `Join ${invitation.organizationName}` : 'ChannelSync invite'}
          </h1>
          {invitation && (
            <p className="text-sm text-muted-foreground">You are invited as {invitation.role.toLowerCase()}.</p>
          )}
        </div>
        {(error || authError) && (
          <p role="alert" className="rounded-md border border-destructive/30 px-3 py-2 text-xs text-destructive">
            {error || authError}
          </p>
        )}
        {body}
      </section>
    </main>
  );
}
