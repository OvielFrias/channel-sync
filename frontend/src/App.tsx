import { AuthProvider, useAuth } from '@/context/AuthContext';
import { RulesProvider } from '@/context/RulesContext';
import { useRoute } from '@/lib/router';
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

function Root() {
  const { isLoggedIn, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Skeleton className="h-8 w-40" />
      </div>
    );
  }

  if (!isLoggedIn) return <LoginPage />;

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
        <Root />
      </RulesProvider>
    </AuthProvider>
  );
}
