import { redirect } from 'next/navigation';
import { getSessionToken } from '@/lib/session';
import { CustomerPoImportForm } from '../customer-po-import-form';

export const metadata = { title: 'Import customer PO | Toplegen' };

export default async function CustomerPoImportPage() {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  return <CustomerPoImportForm />;
}
