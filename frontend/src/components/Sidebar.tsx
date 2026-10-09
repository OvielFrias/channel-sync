import { useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { SEED_DEMO_DATA } from '../lib/graphql';
import { useAuth } from '../context/AuthContext';
import type { ActiveTab } from '../types';
import {
  IconDashboard,
  IconClients,
  IconTrends,
  IconRules,
  IconMeta,
  IconShopify,
  IconDatabase,
  IconMath,
  IconLock,
  IconSettings,
  IconSparkles,
} from './Icons';

interface SidebarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  onOpenAuth: () => void;
  onRefreshData?: () => void;
}

export function Sidebar({ activeTab, onSelectTab, onOpenAuth, onRefreshData }: SidebarProps) {
  const { user, isAdmin, isLoggedIn, logout } = useAuth();
  const [seedDemo, { loading: seeding }] = useMutation(SEED_DEMO_DATA);
  const [seedStatus, setSeedStatus] = useState<string | null>(null);

  const handleSeed = async () => {
    try {
      setSeedStatus('Seeding...');
      await seedDemo();
      setSeedStatus('Seeded!');
      if (onRefreshData) onRefreshData();
      setTimeout(() => setSeedStatus(null), 3000);
    } catch (err: any) {
      setSeedStatus(`Error: ${err.message}`);
      setTimeout(() => setSeedStatus(null), 4000);
    }
  };

  const navItem = (tab: ActiveTab, label: string, IconComponent: any) => {
    const isActive = activeTab === tab;
    return (
      <button
        key={tab}
        onClick={() => onSelectTab(tab)}
        className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-[13.5px] font-medium transition-all ${
          isActive
            ? 'border border-[#4f8cff]/35 bg-gradient-to-r from-[#4f8cff]/20 to-[#4f8cff]/5 text-white shadow-sm'
            : 'border border-transparent text-[#8b9cba] hover:bg-[#141c2d] hover:text-[#e8eefb]'
        }`}
      >
        <span
          className={`flex h-2 w-2 rounded-full transition-all ${
            isActive ? 'bg-[#4f8cff] shadow-[0_0_8px_#4f8cff]' : 'bg-[#5d6d8a]/60'
          }`}
        />
        <IconComponent className={isActive ? 'text-[#4f8cff]' : 'text-[#8b9cba]'} />
        <span>{label}</span>
      </button>
    );
  };

  return (
    <aside className="sticky top-0 flex h-screen w-64 flex-col border-r border-[#1a2438] bg-gradient-to-b from-[#0c1120] to-[#090d16] p-4 text-[#e8eefb]">
      {/* Brand Header */}
      <div className="mb-6 flex items-center gap-3 px-2">
        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#4f8cff] to-[#a56bff] font-black text-white shadow-lg shadow-[#4f8cff]/30">
          CS
        </div>
        <div>
          <h1 className="text-[15px] font-bold tracking-tight text-white">ChannelSync</h1>
          <p className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9cba]">
            Multi-Client Hub
          </p>
        </div>
      </div>

      {/* Nav List */}
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto pr-1">
        {/* Workspace */}
        <div className="flex flex-col gap-1">
          <div className="px-3 text-[10.5px] font-bold uppercase tracking-wider text-[#5d6d8a]">
            Workspace
          </div>
          {navItem('overview', 'Multi-Client Overview', IconDashboard)}
          {navItem('clients', 'Client Accounts', IconClients)}
          {navItem('trends', 'Cross-Platform Trends', IconTrends)}
        </div>

        {/* Connectors & Stubs */}
        <div className="flex flex-col gap-1">
          <div className="px-3 text-[10.5px] font-bold uppercase tracking-wider text-[#5d6d8a]">
            Connectors & Stubs
          </div>
          {navItem('meta-ads', 'Meta Ads Stub', IconMeta)}
          {navItem('shopify', 'Shopify Connector', IconShopify)}
          {navItem('metrics-explorer', 'Raw Metrics Explorer', IconDatabase)}
        </div>

        {/* Configuration & Lab */}
        <div className="flex flex-col gap-1">
          <div className="px-3 text-[10.5px] font-bold uppercase tracking-wider text-[#5d6d8a]">
            Config & Lab
          </div>
          {navItem('rules', 'Threshold Rules & Alerts', IconRules)}
          {navItem('math-lab', 'Analysis & Math Lab', IconMath)}
          {navItem('access', 'Access & Roles', IconLock)}
          {isAdmin && navItem('settings', 'Settings', IconSettings)}
        </div>
      </div>

      {/* Footer controls & User profile */}
      <div className="mt-auto flex flex-col gap-3 border-t border-[#1a2438] pt-3">
        {/* Seed Demo Data button */}
        {import.meta.env.DEV && <button
          onClick={handleSeed}
          disabled={seeding}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#a56bff]/30 bg-[#a56bff]/10 px-3 py-2 text-xs font-semibold text-[#c8a5ff] transition-all hover:bg-[#a56bff]/20 disabled:opacity-50"
        >
          <IconSparkles className="h-4 w-4 text-[#a56bff]" />
          <span>{seeding ? 'Seeding Environment...' : seedStatus || 'Seed Demo Data'}</span>
        </button>}

        {/* User Card */}
        <div className="rounded-lg border border-[#1a2438] bg-[#111827] p-2.5">
          {isLoggedIn ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 overflow-hidden">
                  <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-tr from-[#4f8cff] to-[#a56bff] text-xs font-bold text-white">
                    {user?.email[0].toUpperCase()}
                  </div>
                  <div className="truncate text-xs text-[#e8eefb]" title={user?.email}>
                    {user?.email}
                  </div>
                </div>
                <span
                  className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wider ${
                    isAdmin
                      ? 'border border-[#a56bff]/40 bg-[#a56bff]/15 text-[#caa0ff]'
                      : 'border border-[#2fd48a]/40 bg-[#2fd48a]/15 text-[#7ff0bd]'
                  }`}
                >
                  {user?.role}
                </span>
              </div>
              <div className="flex items-center gap-1.5 pt-1 text-[11px]">
                <button
                  onClick={onOpenAuth}
                  className="flex-1 rounded bg-[#1a2438] px-2 py-1 text-center font-medium text-[#8b9cba] hover:text-white"
                >
                  Switch
                </button>
                <button
                  onClick={logout}
                  className="flex-1 rounded bg-[#1a2438] px-2 py-1 text-center font-medium text-[#ff5d6c] hover:bg-[#ff5d6c]/20"
                >
                  Logout
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={onOpenAuth}
              className="w-full rounded bg-[#4f8cff] py-1.5 text-center text-xs font-semibold text-white shadow-sm hover:bg-[#3b79ee]"
            >
              Log In / Sign Up
            </button>
          )}
        </div>

        <div className="text-center text-[10.5px] text-[#5d6d8a]">
          ChannelSync MVP · Move Fwd validation
        </div>
      </div>
    </aside>
  );
}
