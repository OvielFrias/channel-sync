import { useDemoMode } from '../context/DemoModeContext';
import { DEMO_BLOCKED_MESSAGE } from '../lib/demoMode';

/** A thin strip across the top while presentation mode is on, with a one-click way out. */
export function PresentationBanner() {
  const { on, setOn, blocked } = useDemoMode();
  if (!on) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#a56bff]/40 bg-[#a56bff]/10 px-3 py-1.5 text-xs text-[#caa0ff]">
      <span className="flex items-center gap-2 font-semibold">
        <span className="h-2 w-2 rounded-full bg-[#a56bff]" />
        Presentation mode — sample data
        {blocked && <span className="font-normal text-[#ffd08a]">{DEMO_BLOCKED_MESSAGE}</span>}
      </span>
      <button type="button" onClick={() => setOn(false)} className="rounded-md border border-[#a56bff]/40 px-2 py-0.5 font-semibold hover:bg-[#a56bff]/20">
        Turn off
      </button>
    </div>
  );
}
