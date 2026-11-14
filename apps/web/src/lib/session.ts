import { cookies } from 'next/headers';

export const SESSION_COOKIE_NAME = 'toplegen_session';
export const INTERNAL_SESSION_COOKIE_NAME = 'internal_session';
export const PORTAL_SESSION_COOKIE_NAME = 'portal_session';

export interface SessionUser {
  id: string;
  login: string;
  displayName: string;
  avatarUrl?: string | null;
  roles: string[];
  permissions: string[];
}

export interface InternalStaffUser {
  id: string;
  login: string;
  displayName: string;
  role: string;
}

export async function getSessionToken() {
  const cookieStore = await cookies();
  return cookieStore.get(SESSION_COOKIE_NAME)?.value;
}

export async function getInternalSessionToken() {
  const cookieStore = await cookies();
  return cookieStore.get(INTERNAL_SESSION_COOKIE_NAME)?.value;
}

export async function getPortalSessionToken() {
  const cookieStore = await cookies();
  return cookieStore.get(PORTAL_SESSION_COOKIE_NAME)?.value;
}
