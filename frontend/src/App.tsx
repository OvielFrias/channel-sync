import { useEffect } from 'react';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { useDemoMode } from '@/context/DemoModeContext';
import { RulesProvider } from '@/context/RulesContext';
import { OrganizationProvider } from '@/context/OrganizationContext';
import { ROUTES, isLoginPath, loginRedirectUrl, validateSafeNextPath } from '@/lib/routes';
import { replaceNavigate, useRoute } from '@/lib/router';
import { AppShell } from '@/components/AppShell';
import { LoginPage } from '@/components/LoginPage';
import { InvitePage } from '@/components/InvitePage';
import { ResetPasswordPage } from '@/components/ResetPasswordPage';
import { OAuthConsentView } from '@/components/views/OAuthConsentView';
import { OverviewView } from '@/components/views/OverviewView';
import { ClientAccountsView } from '@/components/views/ClientAccountsView';
import { ClientDetailView } from '@/components/views/ClientDetailView';
import { TrendsView } from '@/components/views/TrendsView';
import { AlertsView } from '@/components/views/AlertsView';
import { SettingsView } from '@/components/views/SettingsView';
import { DeveloperView } from '@/components/views/DeveloperView';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Settings owns agency connections, the Meta app (platform admins) and
 * presentation mode. `/settings` opens Connections for admins and
 * Presentation for everyone else; see SettingsView.
 *
 * Legacy aliases still render here without redirecting so query strings survive:
 * /integrations, /integrations/shopify, /integrations/meta, /shopify, /meta-ads.
 * `/rules` → Alerts; /metrics, /metrics-explorer, /analysis, /math-lab and
 * /access → Developer. The Shopify OAuth callback returns to
 * `/settings/connections?shopify=…`, which Settings handles and then strips.
 */
function CurrentView() {
  const { segments } = useRoute();
  const [first, second] = segments;

  switch (first) {
    case undefined:
      return <OverviewView />;
    case 'clients':
      return second ? <ClientDetailView clientId={second} /> : <ClientAccountsView />;
    case 'trends':
      return <TrendsView />;
    case 'alerts':
    case 'rules':
      return <AlertsView />;
    case 'settings':
      return <SettingsView />;
    case 'integrations':
    case 'shopify':
    case 'meta-ads':
      return <SettingsView />;
    case 'developer':
    case 'metrics':
    case 'metrics-explorer':
    case 'analysis':
    case 'math-lab':
    case 'access':
      return <DeveloperView />;
    default:
      return <OverviewView />;
  }
}

function Content() {
  const { on: presenting } = useDemoMode();
  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-4 sm:px-6 lg:flex lg:h-full lg:min-h-0 lg:flex-col lg:px-8 lg:py-5">
      {/* Remount on a presentation-mode flip so no view keeps state from the other data source. */}
      <CurrentView key={presenting ? 'presentation' : 'live'} />
    </div>
  );
}

function AuthLoadingBoundary() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center" data-testid="auth-loading">
      <Skeleton className="h-8 w-40" />
    </div>
  );
}

export function ApplicationRouter() {
  const { status: session } = useAuth();
  const { path } = useRoute();
  // An expired session routes exactly like a signed-out one: back to /login.
  const status = session === 'expired' ? 'unauthenticated' : session;
  // Invite links work signed in or out, so they skip the login redirects.
  const invite = path === ROUTES.invite;
  const resetPassword = path === ROUTES.resetPassword;

  useEffect(() => {
    if (status === 'loading' || invite || resetPassword) return;

    if (status === 'authenticated' && isLoginPath(path)) {
      const next = validateSafeNextPath(new URLSearchParams(window.location.search).get('next'));
      replaceNavigate(next);
      return;
    }

    if (status === 'unauthenticated' && !isLoginPath(path)) {
      const returnTo = `${path}${window.location.search}`;
      replaceNavigate(loginRedirectUrl(returnTo));
    }
  }, [status, path, invite, resetPassword]);

  if (status === 'loading') {
    return <AuthLoadingBoundary />;
  }

  if (invite) {
    return <InvitePage />;
  }

  if (resetPassword) {
    return <ResetPasswordPage />;
  }

  if (status === 'unauthenticated' && !isLoginPath(path)) {
    return <AuthLoadingBoundary />;
  }

  if (status === 'authenticated' && isLoginPath(path)) {
    return <AuthLoadingBoundary />;
  }

  if (status === 'unauthenticated' && isLoginPath(path)) {
    return <LoginPage />;
  }

  // Signed in only (everyone else was sent to log in first), and outside the app shell.
  if (path === ROUTES.consent) {
    return <OAuthConsentView />;
  }

  return (
    <AppShell>
      <Content />
    </AppShell>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <RulesProvider>
        <OrganizationProvider>
          <ApplicationRouter />
        </OrganizationProvider>
      </RulesProvider>
    </AuthProvider>
  );
}
