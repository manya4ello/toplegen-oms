import { LinkedTradeDocuments } from './linked-trade-documents';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError } from '@/lib/api';
import { Pill } from '@/components/pill';
import { StatusBadge } from '@/components/status-badge';
import { EntityAttachments } from '@/components/entity-attachments';
import {
  DetailViewShell,
  DetailViewHeader,
  PropertiesPanel,
  RightRailSection,
  type PropertyRow,
} from '@/components/detail-shell';
import { getDir } from '@/lib/i18n';
import { getServerLocale } from '@/lib/server-locale';
import { getSessionToken } from '@/lib/session';
import { ContractForm } from '../contract-form';
import {
  contractCreatedByText,
  contractKindLabel,
  contractStatusVariant,
  contractVoidedByText,
  formatContractCeiling,
  formatContractDate,
} from '../contract-presentation';
import { loadContractPageData } from './contract-page-loader';
import { ContractLifecyclePanel } from './contract-lifecycle-panel';

const ACTION_BASE =
  'inline-flex h-[30px] items-center rounded-input px-3 text-[12.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent border';

export async function generateMetadata({ params }: { params: Promise<{ contractId: string }> }) {
  const { contractId } = await params;
  const { t } = await getServerLocale();
  return { title: `${t.pages.contracts.eyebrow} ${contractId} | Toplegen` };
}

export default async function ContractDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ contractId: string }>;
  searchParams: Promise<{ edit?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { locale, t } = await getServerLocale();
  const dir = getDir(locale);
  const copy = t.pages.contracts;

  const { contractId } = await params;
  const { edit } = await searchParams;

  let pageData: Awaited<ReturnType<typeof loadContractPageData>>;
  try {
    pageData = await loadContractPageData(contractId, token);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const { contract, permissions } = pageData;
  const canWrite = permissions.includes('companies.write');
  const isVoided = contract.status === 'voided';
  const editing = edit === '1' && canWrite && !isVoided;
  const basePath = `/app/contracts/${contract.id}`;
  const companyPath = `/app/companies/${contract.companyId}?tab=contracts`;

  const properties: PropertyRow[] = [
    {
      label: copy.fields.company,
      value: (
        <Link href={companyPath} style={{ color: 'var(--accent)' }}>
          {contract.companyName}
        </Link>
      ),
    },
    { label: copy.fields.contractNo, value: <bdi>{contract.contractNo}</bdi>, mono: true },
    { label: copy.fields.kind, value: contractKindLabel(contract.kind, copy) },
    {
      label: copy.fields.status,
      value: (
        <StatusBadge
          value={contract.status}
          labelMap={copy.status}
          variant={contractStatusVariant(contract.status)}
        />
      ),
    },
    {
      label: copy.fields.signedOn,
      value: <bdi>{formatContractDate(contract.signedOn, locale)}</bdi>,
    },
    {
      label: copy.fields.validFrom,
      value: <bdi>{formatContractDate(contract.validFrom, locale)}</bdi>,
    },
    {
      label: copy.fields.validUntil,
      value: (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <bdi>{formatContractDate(contract.validUntil, locale)}</bdi>
          {contract.isExpired && (
            <Pill tone="attention" size="sm">
              {copy.expiredMarker}
            </Pill>
          )}
        </span>
      ),
    },
    {
      label: copy.fields.ceilingAmount,
      value: <bdi>{formatContractCeiling(contract.ceilingAmount, contract.currencyCode, locale)}</bdi>,
      mono: true,
    },
    {
      label: copy.fields.createdBy,
      value: <bdi>{contractCreatedByText(contract, locale)}</bdi>,
    },
  ];

  const header = (
    <DetailViewHeader
      eyebrow={copy.eyebrow}
      title={contract.number}
      status={
        <StatusBadge
          value={contract.status}
          labelMap={copy.status}
          variant={contractStatusVariant(contract.status)}
        />
      }
      subtitle={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link href={companyPath} style={{ color: 'var(--text-1)' }}>
            {contract.companyName}
          </Link>
          <span style={{ color: 'var(--text-3)' }}>
            · <bdi className="mono">{contract.contractNo}</bdi>
          </span>
          {contract.isExpired && (
            <Pill tone="attention" size="sm">
              {copy.expiredMarker}
            </Pill>
          )}
        </span>
      }
      actions={
        <>
          {!editing && canWrite && !isVoided && (
            <Link
              href={`${basePath}?edit=1`}
              className={ACTION_BASE}
              style={{
                background: 'var(--bg-surface)',
                borderColor: 'var(--border-2)',
                color: 'var(--text-1)',
              }}
            >
              {copy.actions.edit}
            </Link>
          )}
          <Link
            href={companyPath}
            className={ACTION_BASE}
            style={{
              background: 'var(--bg-surface)',
              borderColor: 'var(--border-2)',
              color: 'var(--text-2)',
            }}
          >
            {copy.backToCompany}
          </Link>
        </>
      }
    />
  );

  const rightRail = (
    <>
      <PropertiesPanel title={copy.detailsTitle} rows={properties} />
      {isVoided ? (
        <RightRailSection title={copy.voidPanel.voidedHeading}>
          <p className="whitespace-pre-wrap text-[12.5px] leading-5" style={{ color: 'var(--text-2)' }}>
            {contract.voidReason}
          </p>
          <dl className="mt-3 text-[11px]" style={{ color: 'var(--text-3)' }}>
            <dt>{copy.voidPanel.by}</dt>
            <dd className="mt-1" style={{ color: 'var(--text-2)' }}>
              <bdi>{contractVoidedByText(contract, locale)}</bdi>
            </dd>
          </dl>
        </RightRailSection>
      ) : canWrite ? (
        <ContractLifecyclePanel
          contractId={contract.id}
          status={contract.status as 'draft' | 'active' | 'closed'}
          copy={copy}
        />
      ) : null}
    </>
  );

  return (
    <div dir={dir}>
      <DetailViewShell header={header} rightRail={rightRail}>
        {editing ? (
          <ContractForm
            mode="edit"
            companyId={contract.companyId}
            companyName={contract.companyName}
            contract={contract}
            copy={copy}
            cancelHref={basePath}
          />
        ) : (
          contract.notes && (
            <section
              className="rounded-card border p-5"
              style={{ borderColor: 'var(--border-1)', background: 'var(--bg-surface)' }}
            >
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-1)' }}>
                {copy.fields.notes}
              </h2>
              <p
                className="mt-2 whitespace-pre-wrap text-sm leading-6"
                style={{ color: 'var(--text-2)' }}
              >
                {contract.notes}
              </p>
            </section>
          )
        )}
        {permissions.includes('purchase_order.read') && <LinkedTradeDocuments key={contract.id + '-trades'} contractId={contract.id} section="trades" locale={locale} />}
        {permissions.includes('shipment.read') && <LinkedTradeDocuments key={contract.id + '-shipments'} contractId={contract.id} section="shipments" locale={locale} />}
        <EntityAttachments
          entityType="contract"
          entityId={contract.id}
          entityLabel={contract.number}
          title={copy.files.title}
          description={copy.files.description}
          readOnly={isVoided || !canWrite}
        />
      </DetailViewShell>
    </div>
  );
}
