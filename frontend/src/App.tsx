import { useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { AuthModal } from './components/AuthModal';
import { ChatWidget } from './components/ChatWidget';
import { OverviewView } from './components/views/OverviewView';
import { ClientAccountsView } from './components/views/ClientAccountsView';
import { TrendsView } from './components/views/TrendsView';
import { MetaAdsView } from './components/views/MetaAdsView';
import { ShopifyView } from './components/views/ShopifyView';
import { MetricsExplorerView } from './components/views/MetricsExplorerView';
import { RulesView } from './components/views/RulesView';
import { MathLabView } from './components/views/MathLabView';
import { AdminView } from './components/views/AdminView';
import { LoginPage } from './components/LoginPage';
import type { ActiveTab, TimeRange, ThresholdRules } from './types';

const activeTabs: ActiveTab[] = [
  'overview',
  'clients',
  'trends',
  'meta-ads',
  'shopify',
  'metrics-explorer',
  'rules',
  'math-lab',
  'access',
];

function tabFromPath(pathname: string): ActiveTab {
  const pathTab = pathname.replace(/^\/+/, '') as ActiveTab;
  return activeTabs.includes(pathTab) ? pathTab : 'overview';
}

function ChannelSyncApp() {
  const { isLoggedIn, loading } = useAuth();
  const [activeTab, setActiveTab] = useState<ActiveTab>(() => tabFromPath(window.location.pathname));
  const [timeRange, setTimeRange] = useState<TimeRange>('30');
  const [isMockData, setIsMockData] = useState(true);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // Dynamic Threshold Rules
  const [rules, setRules] = useState<ThresholdRules>({
    roasDrop: 20,
    cpaCeiling: 35,
    stockDays: 14,
  });

  const handleRefresh = () => {
    setRefreshKey((k) => k + 1);
  };

  const handleSelectTab = (tab: ActiveTab) => {
    setActiveTab(tab);
    const path = tab === 'overview' ? '/' : `/${tab}`;
    window.history.pushState({ tab }, '', path);
  };

  useEffect(() => {
    const handlePopState = () => setActiveTab(tabFromPath(window.location.pathname));
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const getTabMeta = () => {
    switch (activeTab) {
      case 'overview':
        return {
          title: 'Multi-Client Intelligence Overview',
          subtitle: 'Unified Shopify · Meta Ads · Klaviyo intelligence across active brand portfolios',
        };
      case 'clients':
        return {
          title: 'Client Accounts & Platform Connections',
          subtitle: 'Manage client profile boundaries, timezones, and external provider integrations',
        };
      case 'trends':
        return {
          title: 'Cross-Platform Historical Trends',
          subtitle: 'Overlay ad spend against store revenue across custom timeline granularities',
        };
      case 'meta-ads':
        return {
          title: 'Meta Ads Connector Stub',
          subtitle: 'Live verification for query metaAdsInsights and standardized metric mapping',
        };
      case 'shopify':
        return {
          title: 'Shopify Connector Hub',
          subtitle: 'Per-store OAuth distribution, live order ingestion, and syncShopifyOrders',
        };
      case 'metrics-explorer':
        return {
          title: 'Raw Normalized Metrics Explorer',
          subtitle: 'Direct query inspector for SQLite Metric records and 64-bit scaled integer storage',
        };
      case 'rules':
        return {
          title: 'Dynamic Threshold Rules & Anomaly Detection',
          subtitle: 'Custom alert rules (ROAS drop %, CPA ceiling, stockout warnings) with live re-evaluation',
        };
      case 'math-lab':
        return {
          title: 'Mathematical Analysis Lab',
          subtitle: 'Descriptive stats, linear regression correlation, and Markov chain state transitions',
        };
      case 'access':
        return {
          title: 'Role-Based Access Control',
          subtitle: 'Verify Agency Administrator vs Scoped Client Account Manager permissions',
        };
    }
  };

  const { title, subtitle } = getTabMeta();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#080b12] text-sm text-[#8b9cba]">
        Loading your workspace…
      </div>
    );
  }

  if (!isLoggedIn) return <LoginPage />;

  return (
    <div className="flex min-h-screen bg-[#080b12] text-[#e8eefb]">
      {/* Navigation Sidebar */}
      <Sidebar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onOpenAuth={() => setShowAuthModal(true)}
        onRefreshData={handleRefresh}
      />

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 p-6 lg:p-8">
        <TopBar
          title={title}
          subtitle={subtitle}
          timeRange={timeRange}
          onTimeRangeChange={setTimeRange}
          onRefresh={handleRefresh}
          isMockData={isMockData}
          onToggleMockData={() => setIsMockData(!isMockData)}
        />

        {/* Dynamic View Content */}
        <div key={refreshKey}>
          {activeTab === 'overview' && (
            <OverviewView
              timeRange={timeRange}
              isMockData={isMockData}
              onSelectTab={handleSelectTab}
              rules={rules}
              onChangeRules={setRules}
              onAddClient={() => handleSelectTab('clients')}
            />
          )}

          {activeTab === 'clients' && <ClientAccountsView />}

          {activeTab === 'trends' && <TrendsView timeRange={timeRange} />}

          {activeTab === 'meta-ads' && <MetaAdsView />}

          {activeTab === 'shopify' && <ShopifyView />}

          {activeTab === 'metrics-explorer' && <MetricsExplorerView />}

          {activeTab === 'rules' && <RulesView rules={rules} onChangeRules={setRules} />}

          {activeTab === 'math-lab' && <MathLabView />}

          {activeTab === 'access' && <AdminView />}
        </div>
      </main>

      {/* Chat Widget - hidden, kept as deadcode */}
      {false && <ChatWidget />}

      {/* Authentication Modal */}
      <AuthModal isOpen={showAuthModal} onClose={() => setShowAuthModal(false)} />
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
