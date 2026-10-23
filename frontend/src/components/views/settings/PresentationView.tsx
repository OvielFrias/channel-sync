import { useDemoMode } from '@/context/DemoModeContext';
import { cn } from '@/lib/utils';
import { Section } from '@/components/ui/section';

/** Settings → Presentation: swaps real clients for sample data in this browser only. */
export function PresentationView() {
  const { on, setOn } = useDemoMode();

  return (
    <>
      <div className="space-y-1">
        <h2 className="text-2xl font-semibold tracking-tight lg:text-[1.75rem] lg:leading-9">Presentation</h2>
        <p className="text-xs text-muted-foreground sm:text-sm">
          Show ChannelSync to someone without showing real client data.
        </p>
      </div>

      <Section title="Presentation mode">
        <div className="flex items-start justify-between gap-6">
          <div className="max-w-prose space-y-1 text-sm text-muted-foreground">
            <p>
              Swaps every real client, connection and number for sample data from three fictional
              brands. While it is on, saves, syncs and deletes are blocked and no client data is
              loaded from the server.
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
              'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              on ? 'bg-primary' : 'bg-input',
            )}
          >
            <span
              aria-hidden
              className={cn(
                'block size-4 rounded-full bg-background shadow-sm transition-transform',
                on ? 'translate-x-4' : 'translate-x-0',
              )}
            />
          </button>
        </div>
      </Section>
    </>
  );
}
