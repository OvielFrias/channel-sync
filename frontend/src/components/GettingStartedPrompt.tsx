import { useState } from 'react';
import { X } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { ROUTES } from '@/lib/routes';
import { Link } from '@/components/ui/link';

function storageKey(userId: string): string {
  return `channel-sync:getting-started:${userId}`;
}

export function GettingStartedPrompt() {
  const { user } = useAuth();
  const [visible, setVisible] = useState(() => {
    if (!user) return false;
    return localStorage.getItem(storageKey(user.id)) !== 'dismissed';
  });

  if (!user || !visible) return null;

  const dismiss = () => {
    localStorage.setItem(storageKey(user.id), 'dismissed');
    setVisible(false);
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
