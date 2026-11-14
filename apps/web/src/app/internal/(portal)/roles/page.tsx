// FEAT-094 — legacy /internal/roles route. Brief 6 moved roles into a tab on
// /internal/staff. Redirect so old links keep working.

import { redirect } from 'next/navigation';

export default function InternalRolesPage() {
  redirect('/internal/staff?tab=roles');
}
