import { useEffect, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import {
  Activity,
  BellRing,
  Database,
  FlaskConical,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  Monitor,
  Moon,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Sun,
  TrendingUp,
  Users,
} from 'lucide-react';
import { SEED_DEMO_DATA } from '../lib/graphql';
import { useAuth } from '../context/AuthContext';
import type { ActiveTab } from '../types';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet';

interface SidebarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  onOpenAuth: () => void;
  onRefreshData?: () => void;
}

interface NavItem {
  tab: ActiveTab;
  label: string;
  icon: typeof LayoutDashboard;
}

const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: 'Workspace',
    items: [
      { tab: 'overview', label: 'Overview', icon: LayoutDashboard },
      { tab: 'clients', label: 'Clients', icon: Users },
      { tab: 'trends', label: 'Trends', icon: TrendingUp },
      { tab: 'rules', label: 'Alerts & rules', icon: BellRing },
    ],
  },
  {
    label: 'Connections',
    items: [
      { tab: 'shopify', label: 'Shopify', icon: ShoppingBag },
      { tab: 'meta-ads', label: 'Meta Ads', icon: Megaphone },
    ],
  },
  {
    label: 'Tools',
    items: [
      { tab: 'metrics-explorer', label: 'Metrics explorer', icon: Database },
      { tab: 'math-lab', label: 'Analysis lab', icon: FlaskConical },
      { tab: 'access', label: 'Access & roles', icon: ShieldCheck },
    ],
  },
];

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
    return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'dark';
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

function BrandMark() {
  return (
    <div className="flex items-center gap-2">
      <div className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
        <Activity className="size-4" />
      </div>
      <span className="text-sm font-semibold tracking-tight">ChannelSync</span>
    </div>
  );
}

function NavList({ activeTab, onSelectTab }: Pick<SidebarProps, 'activeTab' | 'onSelectTab'>) {
  return (
    <nav className="flex flex-1 flex-col gap-4 overflow-y-auto">
      {NAV_GROUPS.map((group) => (
        <div key={group.label} className="flex flex-col gap-0.5">
          <div className="px-2 pb-1 text-xs font-medium text-muted-foreground">{group.label}</div>
          {group.items.map(({ tab, label, icon: Icon }) => {
            const isActive = activeTab === tab;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => onSelectTab(tab)}
                aria-current={isActive ? 'page' : undefined}
                className={cn(
                  'flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm transition-colors',
                  isActive
                    ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
                    : 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground'
                )}
              >
                <Icon className="size-4 shrink-0" />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </div>
      ))}
    </nav>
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
    <div className="grid grid-cols-3 gap-1 rounded-lg border border-sidebar-border p-1">
      {options.map(({ value, icon: Icon, label }) => (
        <button
          key={value}
          type="button"
          onClick={() => setTheme(value)}
          aria-label={`${label} theme`}
          aria-pressed={theme === value}
          className={cn(
            'flex h-8 items-center justify-center rounded-md transition-colors',
            theme === value
              ? 'bg-sidebar-accent text-sidebar-accent-foreground'
              : 'text-muted-foreground hover:text-sidebar-foreground'
          )}
        >
          <Icon className="size-4" />
        </button>
      ))}
    </div>
  );
}

function SidebarFooter({ onOpenAuth, onRefreshData }: Pick<SidebarProps, 'onOpenAuth' | 'onRefreshData'>) {
  const { user, isAdmin, isLoggedIn, logout } = useAuth();
  const [seedDemo, { loading: seeding }] = useMutation(SEED_DEMO_DATA);

  const handleSeed = async () => {
    try {
      await seedDemo();
      onRefreshData?.();
    } catch {
      // Ignore if the environment is not seeded yet.
    }
  };

  return (
    <div className="mt-auto flex flex-col gap-3 border-t border-sidebar-border pt-3">
      {import.meta.env.DEV && (
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start text-muted-foreground"
          onClick={handleSeed}
          disabled={seeding}
        >
          <Sparkles className="size-4" />
          {seeding ? 'Seeding…' : 'Seed demo data'}
        </Button>
      )}

      <ThemeToggle />

      {isLoggedIn ? (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium">
              {user?.email[0].toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium" title={user?.email}>
                {user?.email}
              </div>
              <Badge variant={isAdmin ? 'default' : 'secondary'} className="mt-0.5 text-[10px] uppercase">
                {user?.role}
              </Badge>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <Button variant="outline" size="sm" className="flex-1" onClick={onOpenAuth}>
              Switch account
            </Button>
            <Button variant="ghost" size="sm" onClick={logout} aria-label="Log out">
              <LogOut className="size-4" />
            </Button>
          </div>
        </div>
      ) : (
        <Button size="sm" className="w-full" onClick={onOpenAuth}>
          Sign in
        </Button>
      )}
    </div>
  );
}

export function Sidebar(props: SidebarProps) {
  return (
    <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar p-3 text-sidebar-foreground lg:flex">
      <div className="mb-4 px-2 py-2">
        <BrandMark />
      </div>
      <NavList activeTab={props.activeTab} onSelectTab={props.onSelectTab} />
      <SidebarFooter onOpenAuth={props.onOpenAuth} onRefreshData={props.onRefreshData} />
    </aside>
  );
}

export function MobileNav(props: SidebarProps) {
  const [open, setOpen] = useState(false);

  const handleSelect = (tab: ActiveTab) => {
    props.onSelectTab(tab);
    setOpen(false);
  };

  return (
    <div className="sticky top-0 z-40 flex h-14 items-center justify-between border-b border-sidebar-border bg-sidebar px-4 text-sidebar-foreground lg:hidden">
      <BrandMark />
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <Button variant="ghost" size="icon-md" aria-label="Open navigation">
            <Menu className="size-5" />
          </Button>
        </SheetTrigger>
        <SheetContent side="left" className="w-72">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SheetDescription className="sr-only">ChannelSync sections</SheetDescription>
          <div className="mb-4 px-2 py-2">
            <BrandMark />
          </div>
          <NavList activeTab={props.activeTab} onSelectTab={handleSelect} />
          <SidebarFooter onOpenAuth={props.onOpenAuth} onRefreshData={props.onRefreshData} />
        </SheetContent>
      </Sheet>
    </div>
  );
}
