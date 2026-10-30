import { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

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
        setLocalError(null);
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
    <main className="flex min-h-screen items-center justify-center bg-canvas px-4 py-12">
      <section className="w-full max-w-sm rounded-xl bg-background px-6 py-8 shadow-xs ring-1 ring-border sm:px-8">
        <div className="mb-8 space-y-4 text-center">
          <div className="flex justify-center">
            <span className="flex items-center gap-2.5">
              <span aria-hidden className="size-3 rounded-[3px] bg-primary" />
              <span className="text-lg font-semibold tracking-tight">ChannelSync</span>
            </span>
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Welcome to ChannelSync</h1>
            <p className="mt-1 text-sm text-muted-foreground">Multi-client performance intelligence</p>
          </div>
        </div>

        <Tabs value={mode} onValueChange={(value) => setMode(value as 'login' | 'signup')}>
          <TabsList className="mb-5 grid w-full grid-cols-2">
            <TabsTrigger value="login">Log in</TabsTrigger>
            <TabsTrigger value="signup">Create account</TabsTrigger>
          </TabsList>
        </Tabs>
        <p className="mb-4 text-xs text-muted-foreground">
          Production accounts are created by invitation. Password recovery is not available yet;
          contact your organization administrator for access or help signing in.
        </p>

        {(localError || error) && (
          <p className="mb-4 rounded-md border border-destructive/30 px-3 py-2 text-xs text-destructive">
            {localError || error}
          </p>
        )}

        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="login-email">Email address</Label>
            <Input
              id="login-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@agency.com"
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="login-password">Password</Label>
            <Input
              id="login-password"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Minimum 8 characters"
              minLength={8}
              required
            />
          </div>
          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? 'Please wait…' : mode === 'login' ? 'Sign in to workspace' : 'Create account'}
          </Button>
        </form>

        {import.meta.env.DEV && (
          <div className="mt-6 border-t border-border pt-5">
            <p className="mb-3 text-center text-xs text-muted-foreground">Development demo accounts</p>
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => demoLogin('admin')}>
                Agency admin
              </Button>
              <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => demoLogin('user')}>
                Account manager
              </Button>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
