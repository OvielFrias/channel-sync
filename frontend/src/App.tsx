import { useState } from 'react';
import { AuthProvider } from './context/AuthContext';
import { DemoModeProvider, useDemoMode } from './context/DemoModeContext';
import { PresentationBanner } from './components/PresentationBanner';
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
import { SettingsView } from './components/views/SettingsView';
import type { ActiveTab, TimeRange, ThresholdRules } from './types';

function ChannelSyncApp() {
  const [activeTab, setActiveTab] = useState<ActiveTab>(() => {
    // OAuth callbacks send the browser back to /settings (Meta) or /?shopify=... (Shopify, shown on Clients).
    const path = window.location.pathname;
    if (new URLSearchParams(window.location.search).has('shopify')) return 'clients';
    return path === '/shopify' ? 'shopify' : path === '/settings' ? 'settings' : 'overview';
  });
  const [timeRange, setTimeRange] = useState<TimeRange>('30');
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const { on: presenting } = useDemoMode();

  // Dynamic Threshold Rules
  const [rules, setRules] = useState<ThresholdRules>({
    roasDrop: 20,
    cpaCeiling: 35,
    stockDays: 14,
  });

  const handleRefresh = () => {
    setRefreshKey((k) => k + 1);
  };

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
      case 'settings':
        return {
          title: 'Settings',
          subtitle: 'Presentation mode and install-wide integration credentials, such as the Meta app used for Connect with Facebook',
        };
    }
  };

  const { title, subtitle } = getTabMeta();

  return (
    <div className="flex min-h-screen bg-[#080b12] text-[#e8eefb]">
      {/* Navigation Sidebar */}
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onOpenAuth={() => setShowAuthModal(true)}
        onRefreshData={handleRefresh}
      />

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 p-6 lg:p-8">
        <PresentationBanner />
        <TopBar
          title={title}
          subtitle={subtitle}
          timeRange={timeRange}
          onTimeRangeChange={setTimeRange}
          onRefresh={handleRefresh}
        />

        {/* Dynamic View Content: remounts when presentation mode flips so no view keeps the other mode's state */}
        <div key={`${refreshKey}-${presenting}`}>
          {activeTab === 'overview' && (
            <OverviewView
              timeRange={timeRange}
              onSelectTab={setActiveTab}
              rules={rules}
              onChangeRules={setRules}
              onAddClient={() => setActiveTab('clients')}
            />
          )}

          {activeTab === 'clients' && <ClientAccountsView />}

          {activeTab === 'trends' && <TrendsView timeRange={timeRange} />}

          {activeTab === 'meta-ads' && <MetaAdsView onOpenSettings={() => setActiveTab('settings')} />}

          {activeTab === 'shopify' && <ShopifyView />}

          {activeTab === 'metrics-explorer' && <MetricsExplorerView />}

          {activeTab === 'rules' && <RulesView rules={rules} onChangeRules={setRules} />}

          {activeTab === 'math-lab' && <MathLabView />}

          {activeTab === 'access' && <AdminView />}

          {activeTab === 'settings' && <SettingsView />}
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
    <DemoModeProvider>
      <AuthProvider>
        <ChannelSyncApp />
      </AuthProvider>
    </DemoModeProvider>
  );
}
