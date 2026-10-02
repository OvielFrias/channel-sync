import { useState } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { GET_CLIENTS, SET_CLIENT_MEMBERSHIP } from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import type { Client } from '../../types';
import { IconLock } from '../Icons';

export function AdminView() {
  const { user, isAdmin, loginDemo } = useAuth();
  const [targetUserId, setTargetUserId] = useState('');
  const [selectedClientId, setSelectedClientId] = useState('');
  const [membershipStatus, setMembershipStatus] = useState<string | null>(null);

  const { data: clientsData, refetch: refetchClients } = useQuery<{ clients: Client[] }>(GET_CLIENTS);
  const clients = clientsData?.clients ?? [];

  const [setMembership] = useMutation(SET_CLIENT_MEMBERSHIP);

  const handleAssign = async (assigned: boolean) => {
    if (!targetUserId || !selectedClientId) {
      setMembershipStatus('Please enter User ID and select a Client');
      return;
    }
    try {
      setMembershipStatus('Updating membership...');
      await setMembership({
        variables: { clientId: selectedClientId, userId: targetUserId, assigned },
      });
      setMembershipStatus(`Successfully ${assigned ? 'assigned' : 'revoked'} access!`);
      refetchClients();
      setTimeout(() => setMembershipStatus(null), 4000);
    } catch (err: any) {
      setMembershipStatus(`Failed: ${err.message}`);
    }
  };

  return (
    <div className="space-y-6">
      {/* Banner */}
      <div className="rounded-xl border border-[#a56bff]/30 bg-gradient-to-br from-[#181126] to-[#0e1421] p-5 shadow-lg">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#a56bff]/20 text-[#a56bff]">
            <IconLock className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">Access Control &amp; Multi-Tenant Roles</h2>
            <p className="text-xs text-[#8b9cba]">
              Role-based authorization · Admins access all clients; Users access assigned client memberships
            </p>
          </div>
        </div>
      </div>

      {/* Role Switcher Sandbox */}
      <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
        <h3 className="text-sm font-semibold text-white">Interactive Role Testing Switcher</h3>
        <p className="mt-1 text-xs text-[#8b9cba]">
          Switch between agency admin and restricted account manager identities to test scoped queries:
        </p>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {/* Admin card */}
          <div
            className={`rounded-xl border p-4 transition-all ${
              isAdmin
                ? 'border-[#a56bff] bg-[#1a142e] shadow-md shadow-[#a56bff]/15'
                : 'border-[#1a2438] bg-[#101725]'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-bold text-white">Agency Administrator</span>
              <span className="rounded bg-[#a56bff]/20 px-2 py-0.5 text-[10px] font-bold text-[#caa0ff]">
                ADMIN
              </span>
            </div>
            <p className="mt-2 text-xs text-[#8b9cba]">
              Identity: <code className="text-[#cfe0ff]">admin@example.com</code>. Can create clients, register Shopify/Meta integrations, trigger order syncs, and manage memberships.
            </p>
            <button
              onClick={() => loginDemo('admin')}
              disabled={isAdmin}
              className="mt-4 w-full rounded-lg bg-[#a56bff] py-2 text-xs font-bold text-white hover:bg-[#9250f5] disabled:opacity-50"
            >
              {isAdmin ? 'Currently Active Identity' : 'Switch to Admin Role'}
            </button>
          </div>

          {/* User card */}
          <div
            className={`rounded-xl border p-4 transition-all ${
              !isAdmin
                ? 'border-[#2fd48a] bg-[#0c1f19] shadow-md shadow-[#2fd48a]/15'
                : 'border-[#1a2438] bg-[#101725]'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-bold text-white">Client / Account Manager</span>
              <span className="rounded bg-[#2fd48a]/20 px-2 py-0.5 text-[10px] font-bold text-[#7ff0bd]">
                USER
              </span>
            </div>
            <p className="mt-2 text-xs text-[#8b9cba]">
              Identity: <code className="text-[#cfe0ff]">user@example.com</code>. Read-only access scoped strictly to assigned clients via <code>ClientMembership</code>. Cannot create clients or manage integrations.
            </p>
            <button
              onClick={() => loginDemo('user')}
              disabled={!isAdmin}
              className="mt-4 w-full rounded-lg bg-[#2fd48a] py-2 text-xs font-bold text-[#080b12] hover:bg-[#20b26f] disabled:opacity-50"
            >
              {!isAdmin ? 'Currently Active Identity' : 'Switch to Restricted User Role'}
            </button>
          </div>
        </div>

        {/* Current Identity Details */}
        <div className="mt-4 rounded-lg border border-[#23304a] bg-[#0c1120] p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Active User: <strong className="text-white">{user?.email ?? 'Unauthenticated'}</strong>
            </span>
            <span>
              Database User ID: <code className="text-[#cfe0ff]">{user?.id ?? 'None'}</code>
            </span>
            <span>
              Role Authority: <strong className="text-[#ffd08a]">{user?.role ?? 'None'}</strong>
            </span>
          </div>
        </div>
      </div>

      {/* Client Membership Assignment */}
      <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
        <h3 className="text-sm font-semibold text-white">Client Membership Grant / Revocation</h3>
        <p className="mt-1 text-xs text-[#8b9cba]">
          Admin operation (mutation setClientMembership) granting client read scope to a USER account:
        </p>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-semibold text-[#cfe0ff]">User ID</label>
            <input
              type="text"
              placeholder="e.g. cmurd0huh..."
              value={targetUserId}
              onChange={(e) => setTargetUserId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#cfe0ff]">Target Client Account</label>
            <select
              value={selectedClientId}
              onChange={(e) => setSelectedClientId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white"
            >
              <option value="">Select client...</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.id})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-4 flex gap-3">
          <button
            onClick={() => handleAssign(true)}
            disabled={!isAdmin}
            className="rounded-lg bg-[#2fd48a] px-4 py-2 text-xs font-bold text-[#080b12] hover:bg-[#20b26f] disabled:opacity-40"
          >
            Grant Membership (assigned: true)
          </button>
          <button
            onClick={() => handleAssign(false)}
            disabled={!isAdmin}
            className="rounded-lg bg-[#ff5d6c] px-4 py-2 text-xs font-bold text-white hover:bg-[#e04554] disabled:opacity-40"
          >
            Revoke Membership (assigned: false)
          </button>
        </div>

        {membershipStatus && (
          <div className="mt-3 rounded-lg border border-[#4f8cff]/30 bg-[#4f8cff]/10 p-3 text-xs text-[#cfe0ff]">
            {membershipStatus}
          </div>
        )}
      </div>
    </div>
  );
}
