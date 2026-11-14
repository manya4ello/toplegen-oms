import { redirect } from 'next/navigation';
import { getSessionToken } from '@/lib/session';
import { ExternalIntakeForm } from '@/components/external-intake-form';

export const metadata = { title: 'Import incoming document | Toplegen' };
export default async function InboundDocumentImportPage() {
  if (!await getSessionToken()) redirect('/login');
  return <ExternalIntakeForm kind="inbound_shipment" />;
}
