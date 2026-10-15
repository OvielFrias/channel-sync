import { useState } from 'react';
import { useAuth } from '../context/AuthContext';

export function LoginPage() {
  const { login, signup, loginDemo, error } = useAuth();
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setLocalError(null);

    try {
      const success = mode === 'login'
        ? await login(email, password)
        : await signup(email, password);
      if (!success) {
        setLocalError(mode === 'login' ? 'Unable to sign in with those credentials.' : 'Unable to create your account.');
      }
    } catch (submitError) {
      setLocalError(submitError instanceof Error ? submitError.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  const demoLogin = async (role: 'admin' | 'user') => {
    setLoading(true);
    setLocalError(null);
    try {
      if (!(await loginDemo(role))) {
        setLocalError('Demo account is unavailable. Seed the development environment first.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#080b12] px-4 text-[#e8eefb]">
      <section className="w-full max-w-md rounded-2xl border border-[#23304a] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-8 shadow-2xl">
        <div className="mb-8 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-[#4f8cff] to-[#a56bff] font-black text-white shadow-lg shadow-[#4f8cff]/30">
            CS
          </div>
          <div>
            <h1 className="text-lg font-bold text-white">Welcome to ChannelSync</h1>
            <p className="text-xs text-[#8b9cba]">Multi-client performance intelligence</p>
          </div>
        </div>

        <div className="mb-5 flex rounded-lg border border-[#23304a] bg-[#0c1120] p-1">
          {(['login', 'signup'] as const).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setMode(item)}
              className={`flex-1 rounded-md py-2 text-xs font-semibold capitalize ${
                mode === item ? 'bg-[#4f8cff] text-white' : 'text-[#8b9cba] hover:text-white'
              }`}
            >
              {item === 'login' ? 'Log in' : 'Create account'}
            </button>
          ))}
        </div>

        {(localError || error) && (
          <div className="mb-4 rounded-lg border border-[#ff5d6c]/30 bg-[#ff5d6c]/10 p-3 text-xs text-[#ff9aa4]">
            {localError || error}
          </div>
        )}

        <form onSubmit={submit} className="space-y-4">
          <label className="block text-xs font-semibold text-[#cfe0ff]">
            Email address
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@agency.com"
              required
              className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-3 text-sm text-white outline-none focus:border-[#4f8cff]"
            />
          </label>
          <label className="block text-xs font-semibold text-[#cfe0ff]">
            Password
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Minimum 8 characters"
              minLength={8}
              required
              className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-3 text-sm text-white outline-none focus:border-[#4f8cff]"
            />
          </label>
          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg bg-[#4f8cff] py-3 text-sm font-bold text-white shadow-md shadow-[#4f8cff]/20 hover:bg-[#3b79ee] disabled:opacity-50"
          >
            {loading ? 'Please wait…' : mode === 'login' ? 'Sign in to workspace' : 'Create account'}
          </button>
        </form>

        {import.meta.env.DEV && (
          <div className="mt-6 border-t border-[#1a2438] pt-5">
            <p className="mb-3 text-center text-[11px] text-[#5d6d8a]">Development demo accounts</p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={loading}
                onClick={() => demoLogin('admin')}
                className="rounded-lg border border-[#a56bff]/40 bg-[#a56bff]/10 px-3 py-2 text-xs font-semibold text-[#caa0ff] hover:bg-[#a56bff]/20 disabled:opacity-50"
              >
                Agency admin
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => demoLogin('user')}
                className="rounded-lg border border-[#2fd48a]/40 bg-[#2fd48a]/10 px-3 py-2 text-xs font-semibold text-[#7ff0bd] hover:bg-[#2fd48a]/20 disabled:opacity-50"
              >
                Account manager
              </button>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
