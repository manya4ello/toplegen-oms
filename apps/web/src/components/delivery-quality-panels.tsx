import { apiFetch } from '@/lib/api';
import type { Locale } from '@/lib/i18n';
import { qualityCopy, type AgreementWorkspace, type ShipmentQuality } from '@/lib/delivery-quality';
import type { SalesOrderWorkspace, ShipmentWorkspace } from '@/lib/domain';
import { AgreementHistory, ShipmentQualityForms } from './delivery-quality-forms';

const panel = 'space-y-3 rounded-card border border-border-1 bg-surface p-4 text-sm text-text-1';
type Staff = { user: { id: string; tenantId: string; permissions: string[] } };
async function getQuality<T>(path: string, token: string) {
  const headers = { Authorization: 'Bearer ' + token };
  return Promise.all([
    apiFetch<T>(path, { headers }),
    apiFetch<Staff>('/auth/me', { headers }).catch(() => null),
  ]);
}

export async function OrderQualityPanel({
  workspace,
  token,
  locale,
}: {
  workspace: SalesOrderWorkspace;
  token: string;
  locale: Locale;
}) {
  const c = qualityCopy[locale];
  const result = await getQuality<AgreementWorkspace>(
    '/sales-orders/' + workspace.order.id + '/delivery-commitments',
    token,
  ).catch(() => null);
  if (!result) return <p className={panel}>{c.unavailable}</p>;
  const [agreement, me] = result;
  const canWrite =
    me?.user.permissions.includes('sales_order.manage') &&
    !['draft', 'closed', 'cancelled'].includes(workspace.order.status);
  return (
    <section className={panel}>
      <h2 className="font-semibold">{c.agreement}</h2>
      <p>{c.forecast}</p>
      <AgreementHistory
        key={JSON.stringify([me?.user.tenantId, me?.user.id, workspace.order.id])}
        scope={me && canWrite ? me.user.tenantId + ':' + me.user.id : null}
        orderId={workspace.order.id}
        locale={locale}
        agreement={agreement}
      />
    </section>
  );
}

export async function ShipmentQualityPanel({
  workspace,
  token,
  locale,
}: {
  workspace: ShipmentWorkspace;
  token: string;
  locale: Locale;
}) {
  if (workspace.shipment.direction === 'incoming' || !workspace.linkedSalesOrder) return null;
  const c = qualityCopy[locale],
    id = workspace.shipment.id;
  const result = await getQuality<ShipmentQuality>('/shipments/' + id + '/delivery-quality', token).catch(
    () => null,
  );
  if (!result) return <p className={panel}>{c.unavailable}</p>;
  const [data, me] = result;
  if (!data.events.length && !data.releases.length && !data.loads.some((l) => l.criteria)) return null;
  const names = Object.fromEntries(
    workspace.loads.map((load) => [load.id, load.loadRef + ' · ' + load.productName]),
  );
  return (
    <section className={panel}>
      <h2 className="font-semibold">{c.shipment}</h2>
      {data.releases.map((r) => (
        <div key={r.id}>
          <strong>
            {names[r.loadId]} · {r.quantity} · {c.used} {r.consumed}
          </strong>
          <p>
            {r.finding} · {r.evidence} · {r.actorName}
          </p>
        </div>
      ))}
      {data.proofs.map((p) => (
        <p key={p.id}>
          <strong>
            {p.receivedOn} · {p.quantity} {p.uom}
          </strong>{' '}
          · {p.receiver} · {p.source} · {p.actorName}
        </p>
      ))}
      {me && (
        <ShipmentQualityForms
          scope={me.user.tenantId + ':' + me.user.id}
          locale={locale}
          shipmentId={id}
          data={data}
          names={names}
          canProve={me.user.permissions.includes('shipment.write')}
          canAuthorize={
            me.user.permissions.includes('shipment.write') &&
            me.user.permissions.includes('shipment.authorize_release')
          }
        />
      )}
    </section>
  );
}
