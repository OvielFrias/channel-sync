import { useEffect } from 'react';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { RulesProvider } from '@/context/RulesContext';
import { isLoginPath, loginRedirectUrl, validateSafeNextPath } from '@/lib/routes';
import { replaceNavigate, useRoute } from '@/lib/router';
import { AppShell } from '@/components/AppShell';
import { LoginPage } from '@/components/LoginPage';
import { OverviewView } from '@/components/views/OverviewView';
import { ClientAccountsView } from '@/components/views/ClientAccountsView';
import { ClientDetailView } from '@/components/views/ClientDetailView';
import { TrendsView } from '@/components/views/TrendsView';
import { AlertsView } from '@/components/views/AlertsView';
import { IntegrationsView } from '@/components/views/IntegrationsView';
import { DeveloperView } from '@/components/views/DeveloperView';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Route aliases (per the redesign brief):
 * /rules → Alerts; /integrations, /shopify and /meta-ads → Integrations;
 * /metrics, /metrics-explorer, /analysis, /math-lab and /access → Developer.
 * All render without redirecting, so Shopify OAuth return-URL queries keep
 * working (/shopify).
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
    case 'integrations':
    case 'shopify':
    case 'meta-ads':
      return <IntegrationsView />;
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
  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-4 sm:px-6 lg:flex lg:h-full lg:min-h-0 lg:flex-col lg:px-8 lg:py-5">
      <CurrentView />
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

  useEffect(() => {
    if (status === 'loading') return;

    if (status === 'authenticated' && isLoginPath(path)) {
      const next = validateSafeNextPath(new URLSearchParams(window.location.search).get('next'));
      replaceNavigate(next);
      return;
    }

    if (status === 'unauthenticated' && !isLoginPath(path)) {
      const returnTo = `${path}${window.location.search}`;
      replaceNavigate(loginRedirectUrl(returnTo));
    }
  }, [status, path]);

  if (status === 'loading') {
    return <AuthLoadingBoundary />;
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
        <ApplicationRouter />
      </RulesProvider>
    </AuthProvider>
  );
}
