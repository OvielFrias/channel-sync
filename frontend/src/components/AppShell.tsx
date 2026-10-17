import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import {
  BellRing,
  ChevronRight,
  Ellipsis,
  LayoutDashboard,
  LogOut,
  Monitor,
  Moon,
  Sparkles,
  Sun,
  Terminal,
  TrendingUp,
  UserRound,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { GET_CLIENTS, SEED_DEMO_DATA } from '@/lib/graphql';
import { useAuth } from '@/context/AuthContext';
import { useRules } from '@/context/RulesContext';
import { useRoute } from '@/lib/router';
import { evaluateClients } from '@/lib/client-health';
import { cn } from '@/lib/utils';
import { AuthDialog } from '@/components/AuthModal';
import { NotificationCenter } from '@/components/NotificationCenter';
import { Button } from '@/components/ui/button';
import { Link } from '@/components/ui/link';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet';

type Theme = 'light' | 'dark' | 'system';

function applyTheme(theme: Theme) {
  const isDark =
    theme === 'dark' ||
    (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', isDark);
}

function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    const stored = localStorage.getItem('theme');
    return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'light';
  });

  useEffect(() => {
    localStorage.setItem('theme', theme);
    applyTheme(theme);
    if (theme !== 'system') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme('system');
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [theme]);

  return { theme, setTheme };
}

export function Wordmark() {
  return (
    <div className="flex items-center gap-2">
      <span aria-hidden className="size-2.5 rounded-[3px] bg-foreground" />
      <span className="text-sm font-semibold tracking-tight">ChannelSync</span>
    </div>
  );
}

interface NavItem {
  label: string;
  icon: LucideIcon;
  href: string;
  match: (path: string) => boolean;
  alert?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Overview', icon: LayoutDashboard, href: '/', match: (p) => p === '/' },
  { label: 'Clients', icon: Users, href: '/clients', match: (p) => p.startsWith('/clients') },
  { label: 'Trends', icon: TrendingUp, href: '/trends', match: (p) => p === '/trends' },
  {
    label: 'Alerts',
    icon: BellRing,
    href: '/alerts',
    match: (p) => p === '/alerts' || p === '/rules',
    alert: true,
  },
  {
    label: 'Integrations',
    icon: Sparkles,
    href: '/integrations',
    match: (p) => p.startsWith('/integrations') || p === '/shopify' || p === '/meta-ads',
  },
];

const MOBILE_TAB_ITEMS = NAV_ITEMS.filter((item) => item.label !== 'Integrations');

const DEVELOPER_ITEM: NavItem = {
  label: 'Developer',
  icon: Terminal,
  href: '/developer',
  match: (p) => p.startsWith('/developer') || ['/metrics', '/analysis', '/access'].includes(p),
};

/** Count of clients whose status is not `stable`; only evaluated when signed in. */
function useAlertCount() {
  const { isLoggedIn } = useAuth();
  const { rules } = useRules();
  const { data } = useQuery<{
    clients: { id: string; name: string; reportingTimezone: string }[];
  }>(GET_CLIENTS, { skip: !isLoggedIn });
  return useMemo(
    () => evaluateClients(data?.clients ?? [], rules).filter((c) => c.status !== 'stable').length,
    [data?.clients, rules],
  );
}

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const options: { value: Theme; icon: typeof Sun; label: string }[] = [
    { value: 'light', icon: Sun, label: 'Light' },
    { value: 'dark', icon: Moon, label: 'Dark' },
    { value: 'system', icon: Monitor, label: 'System' },
  ];

  return (
    <div className="grid grid-cols-3 gap-1 rounded-md border p-1">
      {options.map(({ value, icon: Icon, label }) => (
        <button
          key={value}
          type="button"
          aria-label={`${label} theme`}
          aria-pressed={theme === value}
          onClick={() => setTheme(value)}
          className={cn(
            'flex h-8 items-center justify-center rounded-sm transition-colors',
            theme === value
              ? 'bg-muted text-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          <Icon className="size-4" />
        </button>
      ))}
    </div>
  );
}

interface AccountRowProps {
  onSwitchAccount: () => void;
}

function AccountRow({ onSwitchAccount }: AccountRowProps) {
  const { user, isLoggedIn } = useAuth();
  const [seedDemo, { loading: seeding }] = useMutation(SEED_DEMO_DATA);

  if (!isLoggedIn) {
    return (
      <Button size="sm" className="w-full" onClick={onSwitchAccount}>
        Sign in
      </Button>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium">
          {user?.email[0].toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium break-all">{user?.email}</div>
          <div className="text-[10px] text-muted-foreground">{user?.role}</div>
        </div>
      </div>
      {import.meta.env.DEV && (
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start text-muted-foreground"
          onClick={() => seedDemo().catch(() => {})}
          disabled={seeding}
        >
          <Sparkles className="size-4" />
          {seeding ? 'Seeding…' : 'Seed demo data'}
        </Button>
      )}
    </div>
  );
}

function DesktopSidebarFooter({ onSwitchAccount }: AccountRowProps) {
  const { logout } = useAuth();
  return (
    <>
      <AccountRow onSwitchAccount={onSwitchAccount} />
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <ThemeToggle />
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Switch account" onClick={onSwitchAccount}>
          <UserRound className="size-4" />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Log out" onClick={logout}>
          <LogOut className="size-4" />
        </Button>
      </div>
    </>
  );
}

function DesktopNavLink({ item }: { item: NavItem }) {
  const { path } = useRoute();
  const active = item.match(path);
  return (
    <Link
      href={item.href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors hover:bg-muted/50',
        active ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      <item.icon className="size-4 shrink-0" />
      <span className="truncate">{item.label}</span>
      {item.alert && <AlertCount />}
    </Link>
  );
}

function AlertCount() {
  const count = useAlertCount();
  if (count <= 0) return null;
  return <span className="ml-auto text-xs tabular-nums text-foreground">{count}</span>;
}

function DesktopSidebar({ onSwitchAccount }: AccountRowProps) {
  return (
    <aside className="hidden h-dvh w-56 shrink-0 flex-col border-r bg-background lg:flex">
      <div className="flex items-center justify-between px-3 py-4">
        <Wordmark />
        <NotificationCenter />
      </div>
      <nav className="flex flex-1 flex-col gap-0.5 px-3">
        {NAV_ITEMS.map((item) => (
          <DesktopNavLink key={item.href} item={item} />
        ))}
      </nav>
      <div className="mt-auto flex flex-col gap-2.5 border-t px-3 py-3">
        <DesktopNavLink item={DEVELOPER_ITEM} />
        <DesktopSidebarFooter onSwitchAccount={onSwitchAccount} />
      </div>
    </aside>
  );
}

function MobileTopBar() {
  return (
    <header className="sticky top-0 z-40 flex h-12 items-center justify-between border-b bg-background px-4 lg:hidden">
      <Wordmark />
      <NotificationCenter />
    </header>
  );
}

function MobileTabButton({ item }: { item: NavItem }) {
  const { path } = useRoute();
  const active = item.match(path);
  return (
    <Link
      href={item.href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-14 flex-col items-center justify-center gap-0.5 transition-colors',
        active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      <item.icon className="size-5 shrink-0" aria-hidden />
      <span className="text-[11px] leading-none">{item.label}</span>
    </Link>
  );
}

function MoreSheet({ onSwitchAccount }: AccountRowProps) {
  const [open, setOpen] = useState(false);
  const { logout } = useAuth();

  const rowClass =
    'flex items-center justify-between gap-2 py-3 text-sm text-foreground transition-colors hover:bg-muted/50';

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button
          type="button"
          className="flex h-14 flex-col items-center justify-center gap-0.5 text-muted-foreground transition-colors hover:text-foreground"
        >
          <Ellipsis className="size-5" aria-hidden />
          <span className="text-[11px] leading-none">More</span>
        </button>
      </SheetTrigger>
      <SheetContent side="bottom">
        <SheetTitle className="sr-only">More navigation</SheetTitle>
        <SheetDescription className="sr-only">
          Integrations, developer tools and account
        </SheetDescription>
        <div className="-mx-4 divide-y">
          <Link href="/integrations" className={rowClass} onClick={() => setOpen(false)}>
            Integrations
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </Link>
          <Link href="/developer" className={rowClass} onClick={() => setOpen(false)}>
            Developer
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </Link>
        </div>
        <AccountRow onSwitchAccount={onSwitchAccount} />
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <ThemeToggle />
          </div>
          <Button variant="ghost" size="icon-sm" aria-label="Switch account" onClick={onSwitchAccount}>
            <UserRound className="size-4" />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Log out" onClick={logout}>
            <LogOut className="size-4" />
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function MobileTabBar({ onSwitchAccount }: AccountRowProps) {
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 border-t bg-background lg:hidden">
      <div className="grid grid-cols-5 pb-[env(safe-area-inset-bottom)]">
        {MOBILE_TAB_ITEMS.map((item) => (
          <MobileTabButton key={item.href} item={item} />
        ))}
        <MoreSheet onSwitchAccount={onSwitchAccount} />
      </div>
    </nav>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const [authOpen, setAuthOpen] = useState(false);

  return (
    <div className="flex min-h-screen bg-background text-foreground lg:h-dvh lg:min-h-0 lg:overflow-hidden">
      <DesktopSidebar onSwitchAccount={() => setAuthOpen(true)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <MobileTopBar />
        <main className="min-w-0 flex-1 pb-[calc(3.5rem+env(safe-area-inset-bottom))] lg:flex lg:min-h-0 lg:flex-col lg:overflow-y-auto lg:pb-0">
          {children}
        </main>
      </div>
      <MobileTabBar onSwitchAccount={() => setAuthOpen(true)} />
      <AuthDialog isOpen={authOpen} onClose={() => setAuthOpen(false)} />
    </div>
  );
}
