import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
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

  const saveAuth = (auth: AuthPayload) => {
    localStorage.setItem('accessToken', auth.accessToken);
    localStorage.setItem('refreshToken', auth.refreshToken);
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
    localStorage.removeItem('accessToken');
    localStorage.removeItem('refreshToken');
    setError(null);
    refetch();
  };

  const refetchUser = async () => {
    await refetch();
  };

  // If no token exists on first load, try logging in as admin@example.com automatically so the app is immediately ready!
  useEffect(() => {
    const token = localStorage.getItem('accessToken');
    if (!token) {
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
