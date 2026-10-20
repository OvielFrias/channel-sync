import { MonitorPlay } from 'lucide-react';
import { useDemoMode } from '@/context/DemoModeContext';
import { DEMO_BLOCKED_MESSAGE } from '@/lib/demoMode';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

/** A thin strip above the page while presentation mode is on, with a one-click way out. */
export function PresentationBanner() {
  const { on, setOn, blocked } = useDemoMode();
  if (!on) return null;
  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b px-4 py-2 text-xs transition-colors sm:px-6 lg:px-8',
        blocked ? 'bg-warning/10 text-warning' : 'bg-muted/50 text-foreground',
      )}
    >
      <span className="flex items-center gap-2">
        <MonitorPlay className="size-4 shrink-0" aria-hidden />
        {blocked ? (
          <span className="font-medium">{DEMO_BLOCKED_MESSAGE}</span>
        ) : (
          <span>
            <span className="font-medium">Presentation mode:</span> showing sample data. Changes are turned off.
          </span>
        )}
      </span>
      <Button variant="outline" size="sm" className="h-7" onClick={() => setOn(false)}>
        Turn off
      </Button>
    </div>
  );
}
