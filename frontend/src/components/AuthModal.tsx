import { useState, type FormEvent } from 'react';
import { useAuth } from '../context/AuthContext';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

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
      if (ok) onSuccess?.();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setLoading(false);
    }
  };

  const handleDemo = async (role: 'admin' | 'user') => {
    setLocalError(null);
    setLoading(true);
    try {
      const ok = await loginDemo(role);
      if (ok) onSuccess?.();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Something went wrong');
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
            placeholder="At least 8 characters"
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
    </div>
  );
}

function ThemeTabs({ mode, onModeChange }: { mode: 'signin' | 'signup'; onModeChange: (mode: 'signin' | 'signup') => void }) {
  return (
    <Tabs value={mode} onValueChange={(value) => onModeChange(value as 'signin' | 'signup')}>
      <TabsList className="grid w-full grid-cols-2">
        <TabsTrigger value="signin">Sign in</TabsTrigger>
        <TabsTrigger value="signup">Sign up</TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

/** Centered narrow sign-in column on a plain background — no card, no shadow. */
export function SignInScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-xs py-12">
        <div className="mb-8 space-y-4 text-center">
          <div className="flex justify-center">
            <span className="flex items-center gap-2">
              <span aria-hidden className="size-2.5 rounded-[3px] bg-foreground" />
              <span className="text-sm font-semibold tracking-tight">ChannelSync</span>
            </span>
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Sign in to ChannelSync</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Use your agency account or a demo account to continue.
            </p>
          </div>
        </div>
        <SignInScreenForm />
      </div>
    </div>
  );
}

/** Sign-in form plus the sign in / sign up mode toggle used on the sign-in screen. */
function SignInScreenForm() {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  return (
    <div className="space-y-5">
      <ThemeTabs mode={mode} onModeChange={setMode} />
      <SignInForm mode={mode} />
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
