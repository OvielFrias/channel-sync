import { useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { X } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useDemoMode } from '@/context/DemoModeContext';
import { ROUTES } from '@/lib/routes';
import { GET_ONBOARDING_STATE, type OnboardingUpdate } from '@/lib/graphql';
import { useUpdateOnboarding } from '@/lib/use-update-onboarding';
import { Link } from '@/components/ui/link';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';

const TUTORIAL_STEPS = [
  {
    label: 'Overview',
    title: 'Start with the overview',
    description: 'See spend, revenue, orders, and which clients need attention across the selected date range.',
  },
  {
    label: 'Clients',
    title: 'Understand each client',
    description: 'Open a client to review orders, inventory, ads, email, notes, integrations, and platform setup.',
  },
  {
    label: 'Trends',
    title: 'Compare performance over time',
    description: 'Use Trends to compare metrics across clients and investigate changes instead of relying on a single summary.',
  },
  {
    label: 'Alerts',
    title: 'Act on what needs attention',
    description: 'Review rule breaches and low-stock alerts, then open the related client to investigate and take action.',
  },
] as const;

export function GettingStartedPrompt() {
  const { user } = useAuth();
  const { on: presenting } = useDemoMode();
  const { data } = useQuery(GET_ONBOARDING_STATE, { skip: !user || presenting });
  const onboarding = data?.onboardingState;

  if (!user || presenting || !onboarding || onboarding.dismissedAt || onboarding.completedAt) return null;
  const step = Math.max(0, Math.min(TUTORIAL_STEPS.length - 1, onboarding.lastStep));
  return <Tutorial key={user.id} step={step} />;
}

function Tutorial({ step }: { step: number }) {
  const [open, setOpen] = useState(false);
  const [updateOnboarding, { loading: saving, error }] = useUpdateOnboarding();
  const save = (variables: OnboardingUpdate) => {
    if (!saving) void updateOnboarding({ variables }).catch(() => {});
  };
  const current = TUTORIAL_STEPS[step];
  const lastStep = TUTORIAL_STEPS.length - 1;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <aside aria-label="Get Started Tutorial" className="mb-4 rounded-lg border bg-background p-4 shadow-xs">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold">Get Started Tutorial</h2>
            <p className="mt-1 max-w-2xl text-xs text-muted-foreground">
              ChannelSync helps agencies and store owners track client performance, spot problems, and decide what to investigate next.
            </p>
          </div>
          <button type="button" aria-label="Dismiss getting started" disabled={saving} onClick={() => save({ dismissed: true })} className="text-muted-foreground hover:text-foreground">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          <DialogTrigger asChild>
            <Button type="button" size="sm" disabled={saving}>
              {step === 0 ? 'Start tutorial' : 'Resume tutorial'}
            </Button>
          </DialogTrigger>
          <Link href={ROUTES.connections} onClick={() => save({ dismissed: true })} className="rounded-md border px-2.5 py-1.5">
            Connect a store
          </Link>
        </div>
        {!open && error && <p role="alert" className="mt-3 text-xs text-destructive">Couldn’t save your tutorial progress. Try again.</p>}
      </aside>

      <DialogContent className="max-w-md">
        <span className="text-xs font-medium text-muted-foreground">
          Step {step + 1} of {TUTORIAL_STEPS.length}
        </span>
        <div className="space-y-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-accent-blue">{current.label}</span>
          <DialogTitle>{current.title}</DialogTitle>
          <DialogDescription>{current.description}</DialogDescription>
        </div>
        {error && <p role="alert" className="text-xs text-destructive">Couldn’t save your tutorial progress. Try again.</p>}
        <div className="flex items-center justify-between">
          <Button type="button" variant="ghost" size="sm" disabled={step === 0 || saving} onClick={() => save({ lastStep: step - 1 })}>
            Back
          </Button>
          {step === lastStep ? (
            <Button type="button" size="sm" disabled={saving} onClick={() => save({ completed: true, lastStep })}>
              Finish tutorial
            </Button>
          ) : (
            <Button type="button" size="sm" disabled={saving} onClick={() => save({ lastStep: step + 1 })}>
              Next
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
