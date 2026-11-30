import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { useAuth } from '@/context/AuthContext';
import { useDemoMode } from '@/context/DemoModeContext';
import { APPROVE_OAUTH_AUTHORIZATION, DENY_OAUTH_AUTHORIZATION, GET_OAUTH_AUTHORIZATION_REQUEST } from '@/lib/graphql';
import type { OAuthAuthorizationRequest } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

const SCOPE_TEXT: Record<string, string> = {
  mcp: 'See and work with the clients and data you can open in ChannelSync, acting as you',
};

/**
 * /consent?request=<id>, where the backend's /oauth/authorize sends the browser after the app's own
 * sign-in. nginx and Vercel serve this path with frame-ancestors 'none', X-Frame-Options DENY and
 * Referrer-Policy no-referrer; the frame check and referrer tag below also cover arriving here by
 * an in-app navigation from the login page, which those headers never saw.
 */
export function OAuthConsentView() {
  const id = new URLSearchParams(window.location.search).get('request') ?? '';
  const framed = window.self !== window.top;
  const { user } = useAuth();
  const { on: presenting } = useDemoMode();
  const { data, loading, error } = useQuery<{ oauthAuthorizationRequest: OAuthAuthorizationRequest | null }>(
    GET_OAUTH_AUTHORIZATION_REQUEST, { variables: { id }, skip: !id || framed || presenting, fetchPolicy: 'network-only' },
  );
  const [approve] = useMutation<{ approveOAuthAuthorization: string }>(APPROVE_OAUTH_AUTHORIZATION);
  const [deny] = useMutation<{ denyOAuthAuthorization: string }>(DENY_OAUTH_AUTHORIZATION);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const request = data?.oauthAuthorizationRequest;

  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'referrer';
    meta.content = 'no-referrer';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  const decide = async (allow: boolean) => {
    if (!request) return;
    setBusy(true);
    setFailure(null);
    try {
      const variables = { id, consentToken: request.consentToken };
      const target = allow
        ? (await approve({ variables })).data?.approveOAuthAuthorization
        : (await deny({ variables })).data?.denyOAuthAuthorization;
      // Stay disabled while the browser leaves. The API clears its consent cookie and sends the
      // browser to the client's callback, with a code on success or access_denied on denial.
      if (target) window.location.assign(target);
    } catch (err) {
      setFailure(err instanceof Error ? err.message : 'Something went wrong.');
      setBusy(false);
    }
  };

  let body;
  if (framed) {
    body = <p className="text-sm">This page cannot be shown inside another site. Open it in its own browser tab.</p>;
  } else if (presenting) {
    body = <p className="text-sm">Turn off presentation mode in Settings, then start again from Claude.</p>;
  } else if (loading) {
    body = <div role="status" aria-label="Loading connection request"><Skeleton className="h-48 w-full" /></div>;
  } else if (error) {
    body = <p role="alert" className="text-sm text-destructive">{error.message}</p>;
  } else if (!request) {
    body = <p className="text-sm text-muted-foreground">This sign-in request has expired or was already used. Start again from Claude.</p>;
  } else {
    body = (
      <div className="space-y-4 text-sm">
        <div className="space-y-2 rounded-lg border border-warning/30 bg-warning/5 p-3">
          <p className="flex flex-wrap items-center gap-2 font-medium">
            <span className="min-w-0 [overflow-wrap:anywhere]">{request.clientName}</span>
            <Badge variant="warning">Unverified</Badge>
          </p>
          <p className="text-xs text-muted-foreground">
            The app chose this name itself. ChannelSync has not checked who runs it, so continue only if you
            just started connecting from Claude in this browser. If someone sent you this link, choose Deny:
            allowing it could connect your account to their Claude.
          </p>
        </div>
        <div className="space-y-1">
          <p className="font-medium">If you allow it, it can:</p>
          <ul className="list-disc space-y-1 pl-5">
            {request.scopes.map((scope) => <li key={scope}>{SCOPE_TEXT[scope] ?? scope}</li>)}
          </ul>
        </div>
        <p className="[overflow-wrap:anywhere]">
          Either way, your browser then goes to <strong>{request.redirectHost}</strong>.
        </p>
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          Signed in as {user?.email}. You can revoke it at any time in Settings, Connected apps. This request
          expires at {new Date(request.expiresAt).toLocaleTimeString()}.
        </p>
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" disabled={busy} onClick={() => void decide(false)}>Deny</Button>
          <Button className="flex-1" disabled={busy} onClick={() => void decide(true)}>Allow</Button>
        </div>
      </div>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-canvas px-4 py-12">
      <section className="w-full max-w-md space-y-6 rounded-xl bg-background px-6 py-8 shadow-xs ring-1 ring-border sm:px-8">
        <div className="space-y-1 text-center">
          <h1 className="text-xl font-semibold tracking-tight">Connect an app to ChannelSync</h1>
          <p className="text-sm text-muted-foreground">An app is asking to use ChannelSync as you.</p>
        </div>
        {failure && (
          <p role="alert" className="rounded-md border border-destructive/30 px-3 py-2 text-xs text-destructive">{failure}</p>
        )}
        {body}
      </section>
    </main>
  );
}
