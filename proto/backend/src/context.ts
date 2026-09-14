import { verifyAccessToken } from './auth.js';

export interface Context {
  userId: string | null;
}

export function userIdFromAuthHeader(auth?: string): string | null {
  if (!auth?.startsWith('Bearer ')) return null;
  return verifyAccessToken(auth.slice(7));
}
