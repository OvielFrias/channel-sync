import { useDemoMode } from '@/context/DemoModeContext';
import { cn } from '@/lib/utils';
import { Section } from '@/components/ui/section';

/** Settings → Presentation: swaps real clients for sample data in this browser only. */
export function PresentationView() {
  const { on, setOn } = useDemoMode();

  return (
    <>
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight lg:text-[1.75rem] lg:leading-9">Presentation</h1>
        <p className="text-xs text-muted-foreground sm:text-sm">
          Show ChannelSync to someone without showing real client data.
        </p>
      </div>

      <Section title="Demo data">
        <div className="flex items-start justify-between gap-4 rounded-xl border bg-card p-4 sm:gap-6">
          <div className="max-w-prose space-y-1 text-sm text-muted-foreground">
            <p>
              Show sample clients and figures from three fictional brands. While presentation mode is on,
              saves, syncs and deletes are blocked, and the dashboard only loads sample data.
            </p>
            <p>This only affects this browser. Everyone else still sees real data.</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label="Presentation mode"
            onClick={() => setOn(!on)}
            className={cn(
              'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border border-transparent p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              on ? 'bg-primary' : 'bg-input',
            )}
          >
            <span
              aria-hidden
              className={cn(
                'block size-4 rounded-full bg-background shadow-sm transition-transform',
                on ? 'translate-x-5' : 'translate-x-0',
              )}
            />
          </button>
        </div>
      </Section>
    </>
  );
}
