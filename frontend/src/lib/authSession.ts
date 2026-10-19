export type AuthSessionStatus = 'loading' | 'authenticated' | 'unauthenticated';

/** Derive session status from auth context; swap to `useAuth().status` when #47 merges. */
export function resolveAuthSessionStatus(loading: boolean, isLoggedIn: boolean): AuthSessionStatus {
  if (loading) return 'loading';
  return isLoggedIn ? 'authenticated' : 'unauthenticated';
}
