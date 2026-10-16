import { createContext, useContext, useState, useEffect, useRef, type ReactNode } from 'react';
import { useQuery, useMutation, useApolloClient } from '@apollo/client/react';
import { uri } from '../lib/apollo';
import { SESSION_EXPIRED_EVENT, clearTokens, getAccessToken, hasRefreshToken, refreshSession, saveTokens } from '../lib/session';
import { ME, LOGIN, SIGNUP } from '../lib/graphql';
import type { User, AuthPayload } from '../types';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  error: string | null;
  isAdmin: boolean;
  isLoggedIn: boolean;
  login: (email: string, password: string) => Promise<boolean>;
  signup: (email: string, password: string) => Promise<boolean>;
  loginDemo: (role: 'admin' | 'user') => Promise<boolean>;
  logout: () => void;
  refetchUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [error, setError] = useState<string | null>(null);
  const { data, loading, refetch } = useQuery<{ me: User | null }>(ME, {
    fetchPolicy: 'network-only',
    errorPolicy: 'all',
  });

  const [loginMutation] = useMutation<{ login: AuthPayload }>(LOGIN);
  const [signupMutation] = useMutation<{ signup: AuthPayload }>(SIGNUP);

  const user = data?.me ?? null;
  const isAdmin = user?.role === 'ADMIN';
  const isLoggedIn = !!user;

  const client = useApolloClient();
  const saveAuth = (auth: AuthPayload) => {
    saveTokens(auth.accessToken, auth.refreshToken);
    setError(null);
  };

  const login = async (email: string, password: string): Promise<boolean> => {
    try {
      setError(null);
      const res = await loginMutation({ variables: { email, password } });
      if (res.data?.login) {
        saveAuth(res.data.login);
        await refetch();
        return true;
      }
      return false;
    } catch (err: any) {
      setError(err.message || 'Login failed');
      return false;
    }
  };

  const signup = async (email: string, password: string): Promise<boolean> => {
    try {
      setError(null);
      const res = await signupMutation({ variables: { email, password } });
      if (res.data?.signup) {
        saveAuth(res.data.signup);
        await refetch();
        return true;
      }
      return false;
    } catch (err: any) {
      setError(err.message || 'Signup failed');
      return false;
    }
  };

  const loginDemo = async (role: 'admin' | 'user'): Promise<boolean> => {
    if (role === 'admin') {
      return login('admin@example.com', 'admin1234');
    } else {
      return login('user@example.com', 'user1234');
    }
  };

  const logout = () => {
    clearTokens();
    setError(null);
    // Drop every cached query so the next account never sees this one's data.
    client.clearStore().then(() => refetch());
  };

  const refetchUser = async () => {
    await refetch();
  };

  // `me` answers null for an expired access token, so renew once before showing login: on load, and
  // again whenever a refetch (such as the cache reset when presentation mode flips) loses the user.
  const triedStartupRefresh = useRef(false);
  useEffect(() => {
    if (user) { triedStartupRefresh.current = false; return; }
    if (loading || triedStartupRefresh.current || !getAccessToken() || !hasRefreshToken()) return;
    triedStartupRefresh.current = true;
    refreshSession(uri).then(ok => { if (ok) refetch(); });
  }, [loading, user, refetch]);

  // A failed renewal elsewhere ends the session: clear cached data and show login.
  useEffect(() => {
    const onExpired = () => { client.clearStore().then(() => refetch()); };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, [client, refetch]);

  // Development convenience only: production builds never sign in as the demo admin.
  useEffect(() => {
    if (import.meta.env.DEV && !getAccessToken()) {
      loginDemo('admin').catch(() => {
        // Ignore if dev database not seeded yet
      });
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        error,
        isAdmin,
        isLoggedIn,
        login,
        signup,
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
