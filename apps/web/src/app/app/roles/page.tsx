import { redirect } from 'next/navigation';

// BUG-151: legacy duplicate of /app/settings/roles (the canonical, nav-linked
// roles admin). Redirect so the old island has a single source of truth.
export default function LegacyRolesPage() {
  redirect('/app/settings/roles');
}
