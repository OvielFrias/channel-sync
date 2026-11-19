import { useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { X } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { ROUTES } from '@/lib/routes';
import { GET_ONBOARDING_STATE, UPDATE_ONBOARDING } from '@/lib/graphql';
import { Link } from '@/components/ui/link';

type OnboardingData = {
  onboardingState?: {
    dismissedAt: string | null;
    completedAt: string | null;
  };
};

export function GettingStartedPrompt() {
  const { user } = useAuth();
  const [dismissedLocally, setDismissedLocally] = useState(false);
  const { data } = useQuery<OnboardingData>(GET_ONBOARDING_STATE, { skip: !user });
  const [updateOnboarding] = useMutation(UPDATE_ONBOARDING);
  const dismissed = dismissedLocally || !!data?.onboardingState?.dismissedAt || !!data?.onboardingState?.completedAt;

  if (!user || dismissed) return null;

  const dismiss = () => {
    setDismissedLocally(true);
    void updateOnboarding({ variables: { dismissed: true }, refetchQueries: [GET_ONBOARDING_STATE] });
  };

  return (
    <aside aria-label="Getting started" className="mb-4 rounded-lg border bg-background p-4 shadow-xs">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold">Welcome to ChannelSync</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Start by connecting a store, inviting your team, or reviewing client alerts.
          </p>
        </div>
        <button type="button" aria-label="Dismiss getting started" onClick={dismiss} className="text-muted-foreground hover:text-foreground">
          <X className="size-4" />
        </button>
      </div>
      <nav aria-label="Getting started links" className="mt-3 flex flex-wrap gap-2 text-xs">
        <Link href={ROUTES.connections} onClick={dismiss} className="rounded-md bg-primary px-2.5 py-1.5 text-primary-foreground">
          Connect a store
        </Link>
        <Link href={ROUTES.members} onClick={dismiss} className="rounded-md border px-2.5 py-1.5">
          Invite a teammate
        </Link>
        <Link href={ROUTES.alerts} onClick={dismiss} className="rounded-md border px-2.5 py-1.5">
          Review alerts
        </Link>
      </nav>
    </aside>
  );
}
