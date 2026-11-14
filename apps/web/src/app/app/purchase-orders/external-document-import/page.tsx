import { redirect } from 'next/navigation';
import { getSessionToken } from '@/lib/session';
import { ExternalIntakeForm } from '@/components/external-intake-form';

export const metadata = { title: 'Import supplier document | Toplegen' };
export default async function SupplierDocumentImportPage() {
  if (!await getSessionToken()) redirect('/login');
  return <ExternalIntakeForm kind="supplier_po" />;
}
