import { useEffect, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { MobileNav, Sidebar } from './components/Sidebar';
import { AuthDialog, SignInForm } from './components/AuthModal';
import { OverviewView } from './components/views/OverviewView';
import { ClientAccountsView } from './components/views/ClientAccountsView';
import { TrendsView } from './components/views/TrendsView';
import { MetaAdsView } from './components/views/MetaAdsView';
import { ShopifyView } from './components/views/ShopifyView';
import { MetricsExplorerView } from './components/views/MetricsExplorerView';
import { RulesView } from './components/views/RulesView';
import { MathLabView } from './components/views/MathLabView';
import { AdminView } from './components/views/AdminView';
import type { ActiveTab, ThresholdRules } from './types';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { Skeleton } from '@/components/ui/skeleton';

const PATH_BY_TAB: Record<ActiveTab, string> = {
  overview: '/',
  clients: '/clients',
  trends: '/trends',
  rules: '/rules',
  shopify: '/shopify',
  'meta-ads': '/meta-ads',
  'metrics-explorer': '/metrics',
  'math-lab': '/analysis',
  access: '/access',
};

const TAB_BY_PATH = new Map<string, ActiveTab>(
  Object.entries(PATH_BY_TAB).map(([tab, path]) => [path, tab] as [string, ActiveTab]),
);

const TAB_META: Record<ActiveTab, { title: string; description: string }> = {
  overview: { title: 'Overview', description: 'Which client accounts need attention right now.' },
  clients: {
    title: 'Clients',
    description: 'Manage client accounts and their Shopify and Meta Ads connections.',
  },
  trends: {
    title: 'Trends',
    description: 'Track spend, revenue, and ROAS over time across your clients.',
  },
  rules: {
    title: 'Alerts & rules',
    description: 'Set the thresholds that decide when an account needs attention.',
  },
  shopify: { title: 'Shopify', description: 'Browse store orders and keep Shopify data in sync.' },
  'meta-ads': { title: 'Meta Ads', description: 'Review ad performance and sync Meta Ads insights.' },
  'metrics-explorer': {
    title: 'Metrics explorer',
    description: 'Inspect the normalized metrics behind the dashboard.',
  },
  'math-lab': {
    title: 'Analysis lab',
    description: 'Run quick statistical analysis on your datasets.',
  },
  access: { title: 'Access & roles', description: 'Control which clients each user can see.' },
};

function tabFromPath(path: string): ActiveTab {
  return TAB_BY_PATH.get(path) ?? 'overview';
}

function ChannelSyncApp() {
  const { isLoggedIn, loading } = useAuth();
  const [activeTab, setActiveTab] = useState<ActiveTab>(() => tabFromPath(window.location.pathname));
  const [showAuthDialog, setShowAuthDialog] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const [rules, setRules] = useState<ThresholdRules>({
    roasDrop: 20,
    cpaCeiling: 35,
    stockDays: 14,
  });

  useEffect(() => {
    const onPopState = () => setActiveTab(tabFromPath(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (tab: ActiveTab) => {
    const path = PATH_BY_TAB[tab];
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setActiveTab(tab);
    window.scrollTo({ top: 0 });
  };

  const handleRefresh = () => setRefreshKey((key) => key + 1);
  const openAuth = () => setShowAuthDialog(true);
  const meta = TAB_META[activeTab];

  const renderView = () => {
    switch (activeTab) {
      case 'overview':
        return (
          <OverviewView
            onSelectTab={navigate}
            rules={rules}
            onChangeRules={setRules}
            onAddClient={() => navigate('clients')}
          />
        );
      case 'clients':
        return <ClientAccountsView />;
      case 'trends':
        return <TrendsView />;
      case 'meta-ads':
        return <MetaAdsView />;
      case 'shopify':
        return <ShopifyView />;
      case 'metrics-explorer':
        return <MetricsExplorerView />;
      case 'rules':
        return <RulesView rules={rules} onChangeRules={setRules} />;
      case 'math-lab':
        return <MathLabView />;
      case 'access':
        return <AdminView />;
    }
  };

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={navigate}
        onOpenAuth={openAuth}
        onRefreshData={handleRefresh}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <MobileNav
          activeTab={activeTab}
          onSelectTab={navigate}
          onOpenAuth={openAuth}
          onRefreshData={handleRefresh}
        />

        <main className="flex-1 min-w-0">
          <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
            {!isLoggedIn ? (
              loading ? (
                <div className="flex min-h-[60vh] items-center justify-center">
                  <Skeleton className="h-8 w-40" />
                </div>
              ) : (
                <div className="flex min-h-[60vh] items-center justify-center">
                  <Card className="w-full max-w-sm">
                    <CardHeader>
                      <CardTitle>Sign in to ChannelSync</CardTitle>
                      <CardDescription>
                        Use your agency account or a demo account to continue.
                      </CardDescription>
                    </CardHeader>
                    <CardContent>
                      <SignInForm />
                    </CardContent>
                  </Card>
                </div>
              )
            ) : (
              <div className="space-y-6">
                <PageHeader
                  title={meta.title}
                  description={meta.description}
                  actions={
                    <Button
                      variant="outline"
                      size="icon-md"
                      onClick={handleRefresh}
                      aria-label="Refresh"
                    >
                      <RotateCw className="size-4" />
                    </Button>
                  }
                />
                <div key={refreshKey}>{renderView()}</div>
              </div>
            )}
          </div>
        </main>
      </div>

      <AuthDialog isOpen={showAuthDialog} onClose={() => setShowAuthDialog(false)} />
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ChannelSyncApp />
    </AuthProvider>
  );
}
