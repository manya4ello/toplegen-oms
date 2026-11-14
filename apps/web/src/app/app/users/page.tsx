import { redirect } from 'next/navigation';

// BUG-151: legacy duplicate of /app/settings/users (the canonical, nav-linked
// users admin). Redirect so the old island has a single source of truth.
export default function LegacyUsersPage() {
  redirect('/app/settings/users');
}
