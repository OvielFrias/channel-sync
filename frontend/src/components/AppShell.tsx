import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import {
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  LogOut,
  Monitor,
  Moon,
  RotateCcw,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  UserRound,
} from 'lucide-react';
import { GET_ONBOARDING_STATE, SEED_DEMO_DATA } from '@/lib/graphql';
import { useAuth } from '@/context/AuthContext';
import { useDemoMode } from '@/context/DemoModeContext';
import { useOrganization } from '@/context/OrganizationContext';
import {
  DEVELOPER_NAV_ITEM,
  NAV_ITEMS,
  ROUTES,
  isSettingsPath,
  settingsNavItems,
  type NavItem,
} from '@/lib/routes';
import { replaceNavigate, useRoute } from '@/lib/router';
import { useClientsHealth } from '@/lib/use-clients-health';
import { useUpdateOnboarding } from '@/lib/use-update-onboarding';
import { cn } from '@/lib/utils';
import { AuthDialog } from '@/components/AuthModal';
import { NotificationCenter } from '@/components/NotificationCenter';
import { GettingStartedPrompt } from '@/components/GettingStartedPrompt';
import { OrganizationPicker } from '@/components/OrganizationPicker';
import { PresentationBanner } from '@/components/PresentationBanner';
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
    <Link
      href={ROUTES.home}
      className="-mx-1 flex items-center gap-2.5 rounded-md px-1 py-0.5 transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span aria-hidden className="size-3 rounded-[3px] bg-primary" />
      <span className="text-base font-semibold tracking-tight sm:text-lg">ChannelSync</span>
    </Link>
  );
}

const MOBILE_TAB_ITEMS = NAV_ITEMS;

/** Gear link to Settings, shared by the desktop footer and the mobile header. */
function SettingsLink() {
  const { path } = useRoute();
  const active = isSettingsPath(path);
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={cn(
        active
          ? 'bg-background text-primary shadow-xs ring-1 ring-border'
          : 'text-muted-foreground hover:text-foreground',
      )}
      asChild
    >
      <Link
        href={ROUTES.settings}
        aria-label="Settings"
        aria-current={active ? 'page' : undefined}
      >
        <Settings className="size-4" />
      </Link>
    </Button>
  );
}

/** Clients that need attention, a warning, or have an open stock alert in the same 30-day range the bell uses. */
function useAlertCount() {
  const { isLoggedIn } = useAuth();
  const { items, stockAlerts } = useClientsHealth('30d', { skip: !isLoggedIn });
  const stockClients = useMemo(
    () => new Set(stockAlerts.filter((alert) => alert.resolvedAt == null).map((alert) => alert.clientId)),
    [stockAlerts],
  );
  return useMemo(
    () =>
      items.filter(
        (c) =>
          stockClients.has(c.client.id) ||
          (!c.health.noData && (c.health.status === 'bad' || c.health.status === 'warn')),
      ).length,
    [items, stockClients],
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
    <div className="grid grid-cols-3 gap-0.5 rounded-md bg-muted p-0.5 ring-1 ring-border">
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
              ? 'bg-background text-foreground shadow-xs'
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

function AccountRow({ onSwitchAccount, onRestarted }: AccountRowProps & { onRestarted?: () => void }) {
  const { user, isLoggedIn } = useAuth();
  const { on: presenting } = useDemoMode();
  const [seedDemo, { loading: seeding }] = useMutation(SEED_DEMO_DATA);
  const [updateOnboarding, restart] = useUpdateOnboarding();
  const { data } = useQuery(GET_ONBOARDING_STATE, { skip: !isLoggedIn || presenting });
  const onboarding = data?.onboardingState;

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
        <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-background text-xs font-medium ring-1 ring-border">
          {user?.email[0].toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium wrap-anywhere">{user?.email}</div>
          {user && <div className="text-xs text-muted-foreground">{user.role === 'ADMIN' ? 'Administrator' : 'Workspace user'}</div>}
        </div>
      </div>
      {!presenting && import.meta.env.DEV && (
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
      {!presenting && (onboarding?.dismissedAt || onboarding?.completedAt) && (
        <>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-muted-foreground"
            disabled={restart.loading}
            onClick={() => {
              void updateOnboarding({ variables: { restart: true } }).then(() => onRestarted?.(), () => {});
            }}
          >
            <RotateCcw className="size-4" />
            Restart getting started
          </Button>
          {restart.error && <p role="alert" className="text-xs text-destructive">Couldn’t restart the tutorial. Try again.</p>}
        </>
      )}
    </div>
  );
}

async function signOut(logout: () => void | Promise<void>) {
  await logout();
  replaceNavigate(ROUTES.login);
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
        <SettingsLink />
        <Button variant="ghost" size="icon-sm" aria-label="Log out" onClick={() => signOut(logout)}>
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
        'flex h-9 w-full shrink-0 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
        active
          ? 'bg-background font-medium text-foreground shadow-xs ring-1 ring-border'
          : 'text-muted-foreground hover:bg-background/60 hover:text-foreground',
      )}
    >
      <item.icon className={cn('size-4 shrink-0', active && 'text-primary')} />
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
  const { path } = useRoute();
  const { isAdmin } = useAuth();
  const { manages } = useOrganization();
  const inSettings = isSettingsPath(path);

  return (
    <aside
      aria-label="Sidebar"
      data-testid="desktop-sidebar"
      className="hidden h-dvh w-56 shrink-0 flex-col bg-canvas lg:flex"
    >
      <div className="flex items-center justify-between px-3 py-4">
        <Wordmark />
        <NotificationCenter />
      </div>
      <OrganizationPicker className="px-3 pb-3" />
      {inSettings ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-2">
          <Link
            href={ROUTES.home}
            className="flex h-9 w-full shrink-0 items-center gap-2 rounded-md px-2.5 text-sm text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground"
          >
            <ChevronLeft className="size-4 shrink-0" />
            <span>Back to app</span>
          </Link>
          <div className="flex shrink-0 flex-col gap-1">
            <h2 className="px-2.5 text-xs font-medium text-muted-foreground">Settings</h2>
            <nav aria-label="Settings" className="flex flex-col gap-0.5">
              {settingsNavItems(isAdmin, manages).map((item) => (
                <DesktopNavLink key={item.href} item={item} />
              ))}
            </nav>
          </div>
        </div>
      ) : (
        <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-2">
          {NAV_ITEMS.map((item) => (
            <DesktopNavLink key={item.href} item={item} />
          ))}
        </nav>
      )}
      <div className="mt-auto flex flex-col gap-2.5 px-3 py-3">
        {!inSettings && isAdmin && <DesktopNavLink item={DEVELOPER_NAV_ITEM} />}
        <DesktopSidebarFooter onSwitchAccount={onSwitchAccount} />
      </div>
    </aside>
  );
}

function MobileTopBar() {
  const { path } = useRoute();
  const { isAdmin } = useAuth();
  const { manages } = useOrganization();
  const inSettings = isSettingsPath(path);

  if (inSettings) {
    return (
      <header className="sticky top-0 z-40 border-b bg-background lg:hidden">
        <div className="flex h-12 items-center justify-between px-4">
          <div className="flex items-center gap-2">
            <Link
              href={ROUTES.home}
              className="-ml-1 flex items-center gap-1.5 rounded-md px-1.5 py-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
              aria-label="Back to app"
            >
              <ChevronLeft className="size-4 shrink-0" />
              <span>Back to app</span>
            </Link>
          </div>
          <span className="text-sm font-semibold">Settings</span>
          <div className="flex items-center gap-1">
            <NotificationCenter />
          </div>
        </div>
        <nav aria-label="Settings sections" className="flex gap-1.5 overflow-x-auto overscroll-x-contain border-t px-4 py-2">
          {settingsNavItems(isAdmin, manages).map((item) => {
            const active = item.match(path);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                  active
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted text-muted-foreground hover:text-foreground',
                )}
              >
                <item.icon className="size-3.5 shrink-0" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </header>
    );
  }

  return (
    <header className="sticky top-0 z-40 flex h-12 items-center justify-between gap-2 border-b bg-background px-4 lg:hidden">
      <Wordmark />
      <OrganizationPicker className="min-w-0 max-w-48 flex-1" />
      <div className="flex shrink-0 items-center gap-1">
        <SettingsLink />
        <NotificationCenter />
      </div>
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
        active ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      <item.icon className={cn('size-5 shrink-0', active && 'text-primary')} aria-hidden />
      <span className="text-[11px] leading-none">{item.label}</span>
    </Link>
  );
}

function MoreSheet({ onSwitchAccount }: AccountRowProps) {
  const [open, setOpen] = useState(false);
  const { logout, isAdmin } = useAuth();

  const rowClass = 'flex min-h-11 items-center gap-2.5 rounded-md px-3 text-sm text-foreground transition-colors hover:bg-muted/50';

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
      <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto rounded-t-xl pb-[max(1rem,env(safe-area-inset-bottom))]">
        <SheetTitle>More</SheetTitle>
        <SheetDescription className="sr-only">
          {isAdmin ? 'Settings, developer tools and account' : 'Settings and account'}
        </SheetDescription>
        <div className="space-y-0.5">
          <Link href={ROUTES.settings} className={rowClass} onClick={() => setOpen(false)}>
            <Settings className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            Settings
            <ChevronRight className="ml-auto size-4 shrink-0 text-muted-foreground" aria-hidden />
          </Link>
          {isAdmin && (
            <Link href={ROUTES.developer} className={rowClass} onClick={() => setOpen(false)}>
              <Terminal className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              Developer
              <ChevronRight className="ml-auto size-4 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          )}
        </div>
        <AccountRow onSwitchAccount={onSwitchAccount} onRestarted={() => setOpen(false)} />
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <ThemeToggle />
          </div>
          <Button variant="ghost" size="icon-sm" aria-label="Switch account" onClick={onSwitchAccount}>
            <UserRound className="size-4" />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Log out" onClick={() => signOut(logout)}>
            <LogOut className="size-4" />
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function MobileTabBar({ onSwitchAccount }: AccountRowProps) {
  return (
    <nav aria-label="Main navigation" className="fixed inset-x-0 bottom-0 z-40 border-t bg-background lg:hidden">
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
    <div className="flex min-h-screen bg-background text-foreground lg:h-dvh lg:min-h-0 lg:overflow-hidden lg:bg-canvas">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-60 focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:ring-2 focus:ring-ring">
        Skip to main content
      </a>
      <DesktopSidebar onSwitchAccount={() => setAuthOpen(true)} />
      <div className="flex min-w-0 flex-1 flex-col lg:my-2 lg:mr-2 lg:overflow-hidden lg:rounded-xl lg:bg-background lg:shadow-xs lg:ring-1 lg:ring-border">
        <MobileTopBar />
        <PresentationBanner />
        <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 pb-[calc(3.5rem+env(safe-area-inset-bottom))] lg:flex lg:min-h-0 lg:flex-col lg:overflow-y-auto lg:pb-0">
          <GettingStartedPrompt />
          {children}
        </main>
      </div>
      <MobileTabBar onSwitchAccount={() => setAuthOpen(true)} />
      <AuthDialog isOpen={authOpen} onClose={() => setAuthOpen(false)} />
    </div>
  );
}
