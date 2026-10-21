import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useApolloClient, useMutation, useQuery } from '@apollo/client/react';
import { LOGIN, ME, SIGNUP, SIGNUP_WITH_INVITE } from '../lib/graphql';
import { demoCredentials } from '../lib/demo';
import {
  ACCESS_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  invalidateSession,
  onSessionEvent,
  readAccessToken,
  readRefreshToken,
  refreshSession,
  revokeSession,
  sessionGeneration,
  writeTokens,
} from '../lib/session';
import type { AuthPayload, User } from '../types';

export type SessionStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'expired';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  error: string | null;
  isAdmin: boolean;
  isLoggedIn: boolean;
  status: SessionStatus;
  login: (email: string, password: string) => Promise<boolean>;
  signup: (email: string, password: string) => Promise<boolean>;
  /** Creates the invited account and joins its organization. */
  signupWithInvite: (token: string, password: string) => Promise<boolean>;
  loginDemo: (role: 'admin' | 'user') => Promise<boolean>;
  logout: () => Promise<void>;
  refetchUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const client = useApolloClient();
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [, noteSessionChange] = useState(0);
  const [transitioning, setTransitioning] = useState(false);
  const restoreAttempted = useRef(false);

  const { data, loading: queryLoading, refetch } = useQuery<{ me: User | null }>(ME, {
    fetchPolicy: 'network-only',
    errorPolicy: 'all',
  });

  const [loginMutation] = useMutation<{ login: AuthPayload }>(LOGIN);
  const [signupMutation] = useMutation<{ signup: AuthPayload }>(SIGNUP);
  const [inviteSignupMutation] = useMutation<{ signupWithInvite: AuthPayload }>(SIGNUP_WITH_INVITE);

  useEffect(() => onSessionEvent(() => {
    restoreAttempted.current = true;
    setExpired(true);
    noteSessionChange((version) => version + 1);
    void client.clearStore();
  }), [client]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== ACCESS_TOKEN_KEY && event.key !== REFRESH_TOKEN_KEY) return;
      if (readAccessToken() || readRefreshToken()) return;
      restoreAttempted.current = true;
      setExpired(false);
      noteSessionChange((version) => version + 1);
      void client.clearStore();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [client]);

  const me = data?.me ?? null;
  const hasSession = !!(readAccessToken() || readRefreshToken());

  useEffect(() => {
    if (queryLoading || me || expired || !readRefreshToken() || restoreAttempted.current) return;
    restoreAttempted.current = true;
    const started = sessionGeneration();
    const failedAccess = readAccessToken();
    void refreshSession(failedAccess).then(async (ok) => {
      if (sessionGeneration() !== started || !ok) return;
      restoreAttempted.current = false;
      await refetch();
    });
  }, [expired, me, queryLoading, refetch]);

  let status: SessionStatus;
  if (expired && !hasSession) status = 'expired';
  else if (me && hasSession) status = 'authenticated';
  else if (queryLoading || hasSession) status = 'loading';
  else status = 'unauthenticated';

  const user = status === 'authenticated' ? me : null;
  const isAdmin = user?.role === 'ADMIN';
  const isLoggedIn = status === 'authenticated';
  const loading = status === 'loading' || transitioning;

  const applyAuth = async (auth: AuthPayload) => {
    restoreAttempted.current = true;
    writeTokens(auth);
    setExpired(false);
    setError(null);
    setTransitioning(true);
    try {
      await client.clearStore();
      await refetch();
    } finally {
      restoreAttempted.current = false;
      setTransitioning(false);
    }
  };

  const login = async (email: string, password: string): Promise<boolean> => {
    try {
      setError(null);
      const res = await loginMutation({ variables: { email, password } });
      if (!res.data?.login) return false;
      await applyAuth(res.data.login);
      return true;
    } catch (err: unknown) {
      setError(errorMessage(err, 'Login failed'));
      return false;
    }
  };

  const signup = async (email: string, password: string): Promise<boolean> => {
    try {
      setError(null);
      const res = await signupMutation({ variables: { email, password } });
      if (!res.data?.signup) return false;
      await applyAuth(res.data.signup);
      return true;
    } catch (err: unknown) {
      setError(errorMessage(err, 'Signup failed'));
      return false;
    }
  };

  const signupWithInvite = async (token: string, password: string): Promise<boolean> => {
    try {
      setError(null);
      const res = await inviteSignupMutation({ variables: { token, password } });
      if (!res.data?.signupWithInvite) return false;
      await applyAuth(res.data.signupWithInvite);
      return true;
    } catch (err: unknown) {
      setError(errorMessage(err, 'Signup failed'));
      return false;
    }
  };

  const loginDemo = async (role: 'admin' | 'user'): Promise<boolean> => {
    const account = demoCredentials(role);
    if (!account) return false;
    return login(account.email, account.password);
  };

  const logout = async () => {
    const refreshToken = invalidateSession();
    restoreAttempted.current = true;
    setExpired(false);
    setError(null);
    noteSessionChange((version) => version + 1);
    try {
      await revokeSession(refreshToken);
    } finally {
      await client.clearStore();
    }
  };

  const refetchUser = async () => {
    await refetch();
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        error,
        isAdmin,
        isLoggedIn,
        status,
        login,
        signup,
        signupWithInvite,
        loginDemo,
        logout,
        refetchUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}
