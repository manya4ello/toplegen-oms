// FEAT-094 — legacy /internal/users route. Brief 6 moved staff management to
// /internal/staff. This page just redirects so old links keep working.

import { redirect } from 'next/navigation';

export default function InternalUsersPage() {
  redirect('/internal/staff');
}
