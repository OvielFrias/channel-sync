import { useState, type FormEvent } from 'react';
import { useAuth } from '../context/AuthContext';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface SignInFormProps {
  onSuccess?: () => void;
  /** Optional controlled mode; uncontrolled defaults to sign in. */
  mode?: 'signin' | 'signup';
}

export function SignInForm({ onSuccess, mode: modeProp }: SignInFormProps) {
  const { login, signup, loginDemo, error } = useAuth();
  const [ownMode] = useState<'signin' | 'signup'>('signin');
  const mode = modeProp ?? ownMode;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const message = localError || error;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setLocalError(null);
    setLoading(true);
    try {
      const ok = mode === 'signin' ? await login(email, password) : await signup(email, password);
      if (ok) {
        onSuccess?.();
      } else {
        setLocalError(
          mode === 'signin' ? 'Unable to sign in with those credentials.' : 'Unable to create your account.',
        );
      }
    } catch {
      setLocalError(
        mode === 'signin' ? 'Unable to sign in with those credentials.' : 'Unable to create your account.',
      );
    } finally {
      setLoading(false);
    }
  };

  const handleDemo = async (role: 'admin' | 'user') => {
    setLocalError(null);
    setLoading(true);
    try {
      const ok = await loginDemo(role);
      if (ok) {
        onSuccess?.();
      } else {
        setLocalError('Demo account is unavailable. Seed the development environment first.');
      }
    } catch {
      setLocalError('Demo account is unavailable. Seed the development environment first.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      {message && (
        <p className="rounded-md border border-destructive/30 px-3 py-2 text-xs text-destructive">
          {message}
        </p>
      )}

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="auth-email">Email</Label>
          <Input
            id="auth-email"
            type="email"
            autoComplete="email"
            placeholder="name@agency.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="auth-password">Password</Label>
          <Input
            id="auth-password"
            type="password"
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            placeholder="Minimum 8 characters"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            minLength={8}
            required
          />
        </div>

        <Button type="submit" className="w-full" disabled={loading}>
          {loading ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}
        </Button>
      </form>

      {import.meta.env.DEV && (
        <>
          <div className="flex items-center gap-2">
            <div className="h-px flex-1 bg-border" />
            <span className="text-xs text-muted-foreground">Demo accounts</span>
            <div className="h-px flex-1 bg-border" />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => handleDemo('admin')}
            >
              Admin
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => handleDemo('user')}
            >
              Account manager
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

interface AuthDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function AuthDialog({ isOpen, onClose }: AuthDialogProps) {
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Switch account</DialogTitle>
          <DialogDescription>Sign in with a different ChannelSync account.</DialogDescription>
        </DialogHeader>
        <SignInForm onSuccess={onClose} />
      </DialogContent>
    </Dialog>
  );
}
