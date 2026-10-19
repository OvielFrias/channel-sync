import type { Integration } from '../types';
import { InventoryTab } from './views/clients/channels/InventoryTab';

/**
 * Re-exported for backwards compatibility with any components still using the legacy section.
 */
export function ShopifyInventorySection({
  integrationId,
  storeName,
}: {
  integrationId: string;
  storeName?: string;
}) {
  const dummyIntegration: Integration = {
    id: integrationId,
    clientId: '',
    platform: 'shopify',
    sourceAccountId: storeName || integrationId,
    sourceTimezone: 'UTC',
    enabled: true,
    connectionStatus: 'connected',
    installUrl: null,
  };

  return <InventoryTab integrations={[dummyIntegration]} />;
}
