import { useRoute, navigate } from '@/lib/router';
import { Page } from '@/components/ui/page-layout';
import { PageHeader } from '@/components/ui/page-header';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { MetricsExplorerView } from './MetricsExplorerView';
import { MathLabView } from './MathLabView';
import { AdminView } from './AdminView';

type DeveloperTab = 'metrics' | 'analysis' | 'access';

function tabFromPath(path: string): DeveloperTab {
  if (path === '/developer/analysis' || path === '/analysis' || path === '/math-lab') return 'analysis';
  if (path === '/developer/access' || path === '/access') return 'access';
  return 'metrics';
}

export function DeveloperView() {
  const { path } = useRoute();
  const tab = tabFromPath(path);

  return (
    <Page>
      <PageHeader
        title="Developer"
        description="Tools for verifying the data pipeline and permissions."
      />
      <Tabs value={tab} onValueChange={(value) => navigate(`/developer/${value}`)} className="min-w-0 shrink-0">
        <TabsList aria-label="Developer tools" className="w-full justify-start gap-4 overflow-x-auto px-1">
          <TabsTrigger value="metrics" className="flex-none">Metrics explorer</TabsTrigger>
          <TabsTrigger value="analysis" className="flex-none">Analysis lab</TabsTrigger>
          <TabsTrigger value="access" className="flex-none">Access &amp; roles</TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === 'metrics' && <MetricsExplorerView />}
      {tab === 'analysis' && <MathLabView />}
      {tab === 'access' && <AdminView />}
    </Page>
  );
}
