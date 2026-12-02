import { useEffect, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RESET_PASSWORD } from '@/lib/graphql';
import { invalidateSession } from '@/lib/session';

export function ResetPasswordPage() {
  const [token, setToken] = useState(() => window.location.hash.slice(1));
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [complete, setComplete] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resetPassword] = useMutation<{ resetPassword: boolean }>(RESET_PASSWORD);

  useEffect(() => {
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError('Your password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('The passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const result = await resetPassword({ variables: { token, password } });
      if (!result.data?.resetPassword) {
        setToken('');
        setError('This reset link is invalid or has expired. Request a new link and try again.');
        return;
      }
      setComplete(true);
      invalidateSession();
      // The server has already revoked all refresh tokens. Reloading updates AuthContext immediately.
      window.setTimeout(() => window.location.assign('/login'), 1500);
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : 'Unable to reset your password.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-canvas px-4 py-12">
      <section className="w-full max-w-sm rounded-xl bg-background px-6 py-8 shadow-xs ring-1 ring-border sm:px-8">
        <div className="mb-7 space-y-3 text-center">
          <div className="flex justify-center">
            <span className="flex items-center gap-2.5">
              <span aria-hidden className="size-3 rounded-[3px] bg-primary" />
              <span className="text-lg font-semibold tracking-tight">ChannelSync</span>
            </span>
          </div>
          <h1 className="text-xl font-semibold tracking-tight">Choose a new password</h1>
        </div>

        {complete ? (
          <p role="status" className="rounded-md border border-border bg-muted/40 px-3 py-3 text-center text-sm text-muted-foreground">
            Your password has been changed. Taking you to sign in…
          </p>
        ) : !token ? (
          <div className="space-y-4">
            <p role="alert" className="text-sm text-muted-foreground">
              This reset link is invalid or has expired. Request a new password reset link from the login page.
            </p>
            <Button type="button" className="w-full" onClick={() => window.location.assign('/login')}>
              Back to log in
            </Button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4" aria-busy={loading}>
            <div className="space-y-1.5">
              <Label htmlFor="new-password">New password</Label>
              <Input id="new-password" type="password" autoComplete="new-password" minLength={8} required value={password} onChange={event => setPassword(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="confirm-password">Confirm new password</Label>
              <Input id="confirm-password" type="password" autoComplete="new-password" minLength={8} required value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} />
            </div>
            {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p>}
            <Button type="submit" className="w-full" disabled={loading}>{loading ? 'Please wait…' : 'Update password'}</Button>
          </form>
        )}
      </section>
    </main>
  );
}
