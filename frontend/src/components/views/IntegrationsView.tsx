import { useRoute, navigate } from '@/lib/router';
import { PageHeader } from '@/components/ui/page-header';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ShopifyView } from './ShopifyView';
import { MetaAdsView } from './MetaAdsView';

type IntegrationTab = 'shopify' | 'meta';

function tabFromPath(path: string): IntegrationTab {
  return path === '/integrations/meta' || path === '/meta-ads' ? 'meta' : 'shopify';
}

export function IntegrationsView() {
  const { path } = useRoute();
  const tab = tabFromPath(path);

  return (
    <div className="space-y-8">
      <PageHeader
        title="Integrations"
        description="Connect each client's store and ad accounts."
      />
      <Tabs
        value={tab}
        onValueChange={(value) => navigate(value === 'meta' ? '/integrations/meta' : '/integrations/shopify')}
      >
        <TabsList aria-label="Integrations">
          <TabsTrigger value="shopify">Shopify</TabsTrigger>
          <TabsTrigger value="meta">Meta Ads</TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === 'shopify' ? <ShopifyView /> : <MetaAdsView />}
    </div>
  );
}
