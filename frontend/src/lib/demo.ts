export interface DemoAccount {
  email: string;
  password: string;
}

/** Demo passwords exist only in development builds. Production dead-code elimination drops this branch. */
export function demoCredentials(role: 'admin' | 'user'): DemoAccount | null {
  if (!import.meta.env.DEV) return null;
  if (role === 'admin') return { email: 'admin@example.com', password: 'admin1234' };
  return { email: 'user@example.com', password: 'user1234' };
}
