import { useRoute, navigate } from '@/lib/router';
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
    <div className="space-y-8">
      <PageHeader
        title="Developer"
        description="Tools for verifying the data pipeline and permissions."
      />
      <Tabs
        value={tab}
        onValueChange={(value) => navigate(`/developer/${value}`)}
      >
        <TabsList aria-label="Developer tools">
          <TabsTrigger value="metrics">Metrics explorer</TabsTrigger>
          <TabsTrigger value="analysis">Analysis lab</TabsTrigger>
          <TabsTrigger value="access">Access &amp; roles</TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === 'metrics' && <MetricsExplorerView />}
      {tab === 'analysis' && <MathLabView />}
      {tab === 'access' && <AdminView />}
    </div>
  );
}
