import { useState } from 'react';
import { useAuth } from '../context/AuthContext';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function AuthModal({ isOpen, onClose }: AuthModalProps) {
  const { login, signup, loginDemo, error } = useAuth();
  const [tab, setTab] = useState<'login' | 'signup' | 'demo'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [localErr, setLocalErr] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalErr(null);
    setLoading(true);

    try {
      let ok = false;
      if (tab === 'login') {
        ok = await login(email, password);
      } else {
        ok = await signup(email, password);
      }
      if (ok) {
        onClose();
      }
    } catch (err: any) {
      setLocalErr(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleDemo = async (role: 'admin' | 'user') => {
    setLoading(true);
    setLocalErr(null);
    try {
      const ok = await loginDemo(role);
      if (ok) onClose();
    } catch (err: any) {
      setLocalErr(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-[#23304a] bg-[#111827] p-6 shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#1a2438] pb-3">
          <h3 className="text-base font-bold text-white">ChannelSync Authentication</h3>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-[#8b9cba] hover:bg-[#1a2438] hover:text-white"
          >
            ✕
          </button>
        </div>

        {/* Tab switch */}
        <div className="mt-4 flex rounded-lg border border-[#23304a] bg-[#0c1120] p-1">
          <button
            onClick={() => setTab('login')}
            className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-all ${
              tab === 'login' ? 'bg-[#4f8cff] text-white shadow-sm' : 'text-[#8b9cba] hover:text-white'
            }`}
          >
            Log In
          </button>
          <button
            onClick={() => setTab('signup')}
            className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-all ${
              tab === 'signup' ? 'bg-[#4f8cff] text-white shadow-sm' : 'text-[#8b9cba] hover:text-white'
            }`}
          >
            Sign Up
          </button>
          {import.meta.env.DEV && <button
            onClick={() => setTab('demo')}
            className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-all ${
              tab === 'demo' ? 'bg-[#a56bff] text-white shadow-sm' : 'text-[#8b9cba] hover:text-white'
            }`}
          >
            Quick Presets
          </button>}
        </div>

        {(localErr || error) && (
          <div className="mt-3 rounded-lg border border-[#ff5d6c]/30 bg-[#ff5d6c]/10 p-2.5 text-xs text-[#ff9aa4]">
            {localErr || error}
          </div>
        )}

        {tab === 'demo' ? (
          <div className="mt-4 space-y-3">
            <p className="text-xs text-[#8b9cba]">
              Select a preconfigured identity to immediately test scoped queries and role boundaries:
            </p>

            <button
              onClick={() => handleDemo('admin')}
              disabled={loading}
              className="flex w-full items-center justify-between rounded-xl border border-[#a56bff]/40 bg-[#a56bff]/10 p-3.5 text-left transition-all hover:bg-[#a56bff]/20"
            >
              <div>
                <div className="text-xs font-bold text-white">Log in as Agency Admin</div>
                <div className="text-[11px] text-[#caa0ff]">admin@example.com (Full Permissions)</div>
              </div>
              <span className="rounded bg-[#a56bff]/30 px-2 py-0.5 text-[10px] font-bold text-white">
                ADMIN
              </span>
            </button>

            <button
              onClick={() => handleDemo('user')}
              disabled={loading}
              className="flex w-full items-center justify-between rounded-xl border border-[#2fd48a]/40 bg-[#2fd48a]/10 p-3.5 text-left transition-all hover:bg-[#2fd48a]/20"
            >
              <div>
                <div className="text-xs font-bold text-white">Log in as Account Manager</div>
                <div className="text-[11px] text-[#7ff0bd]">user@example.com (Assigned Clients Only)</div>
              </div>
              <span className="rounded bg-[#2fd48a]/30 px-2 py-0.5 text-[10px] font-bold text-[#080b12]">
                USER
              </span>
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-[#cfe0ff]">Email Address</label>
              <input
                type="email"
                placeholder="name@agency.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#cfe0ff]">Password</label>
              <input
                type="password"
                placeholder="Min 8 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
                required
                minLength={8}
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-[#4f8cff] py-2.5 text-xs font-bold text-white shadow-md hover:bg-[#3b79ee] disabled:opacity-50"
            >
              {loading ? 'Processing...' : tab === 'login' ? 'Sign In to Workspace' : 'Create Account'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
