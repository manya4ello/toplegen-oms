import Link from 'next/link';
import { Button } from '@/components/button';
import { StatusBadge } from '@/components/status-badge';
import { ContractForm } from '@/app/app/contracts/contract-form';
import {
  contractKindLabel,
  contractStatusVariant,
  contractValidityRangeText,
  formatContractCeiling,
  type ContractsCopy,
} from '@/app/app/contracts/contract-presentation';
import type { ContractItem } from '@/lib/domain';
import type { Locale } from '@/lib/i18n';
import { ComingSoonPane, TabPaneShell } from './company-tabs';

/**
 * Company card · Contracts tab (FEAT-143 step B). Server component: the list
 * is fetched by the page alongside the other eagerly-loaded tab counts (the
 * same way `companyFiles` is), and the "New contract" affordance is driven
 * entirely by the `?tab=contracts&new=1` query — no client state needed here,
 * only inside `ContractForm` itself and the detail page's lifecycle actions.
 */
export function ContractsTab({
  contracts,
  companyId,
  companyName,
  canWrite,
  showCreateForm,
  locale,
  copy,
  paneTitle,
}: {
  contracts: ContractItem[];
  companyId: string;
  companyName: string;
  canWrite: boolean;
  showCreateForm: boolean;
  locale: Locale;
  copy: ContractsCopy;
  /** The tab's own label ({@link companyTabLabels}'s `contracts`), reused as this pane's heading. */
  paneTitle: string;
}) {
  const basePath = `/app/companies/${companyId}?tab=contracts`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {canWrite && showCreateForm && (
        <ContractForm
          mode="create"
          companyId={companyId}
          companyName={companyName}
          copy={copy}
          cancelHref={basePath}
        />
      )}

      {canWrite && !showCreateForm && (
        <div>
          <Link href={`${basePath}&new=1`} scroll={false} style={{ textDecoration: 'none' }}>
            <Button variant="primary">{copy.actions.newContract}</Button>
          </Link>
        </div>
      )}

      {contracts.length === 0 ? (
        <ComingSoonPane title={copy.tabEmptyTitle} hint={copy.tabEmptyHint} />
      ) : (
        <TabPaneShell title={`${paneTitle} · ${contracts.length}`}>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
              <thead>
                <tr
                  style={{
                    borderBottom: '1px solid var(--border-1)',
                    color: 'var(--text-3)',
                    fontSize: 11,
                    textTransform: 'uppercase',
                    letterSpacing: 0.5,
                  }}
                >
                  <th style={{ padding: '10px 14px', textAlign: 'start' }}>{copy.fields.number}</th>
                  <th style={{ padding: '10px 14px', textAlign: 'start' }}>{copy.fields.contractNo}</th>
                  <th style={{ padding: '10px 14px', textAlign: 'start' }}>{copy.fields.kind}</th>
                  <th style={{ padding: '10px 14px', textAlign: 'start' }}>{copy.colValidity}</th>
                  <th style={{ padding: '10px 14px', textAlign: 'end' }}>{copy.fields.ceilingAmount}</th>
                  <th style={{ padding: '10px 14px', textAlign: 'start' }}>{copy.fields.status}</th>
                  <th style={{ padding: '10px 14px' }} />
                </tr>
              </thead>
              <tbody>
                {contracts.map((contract) => (
                  <tr key={contract.id} style={{ borderBottom: '1px solid var(--border-1)' }}>
                    <td className="mono" style={{ padding: '10px 14px', fontWeight: 500 }}>
                      <bdi>{contract.number}</bdi>
                    </td>
                    <td className="mono" style={{ padding: '10px 14px', color: 'var(--text-3)' }}>
                      <bdi>{contract.contractNo}</bdi>
                    </td>
                    <td style={{ padding: '10px 14px', color: 'var(--text-2)' }}>
                      {contractKindLabel(contract.kind, copy)}
                    </td>
                    <td style={{ padding: '10px 14px', color: 'var(--text-2)' }}>
                      <bdi>{contractValidityRangeText(contract.validFrom, contract.validUntil, locale)}</bdi>
                      {contract.isExpired && (
                        <span
                          style={{
                            marginInlineStart: 6,
                            fontSize: 10.5,
                            fontWeight: 600,
                            color: 'var(--tone-attention-fg)',
                          }}
                        >
                          {copy.expiredMarker}
                        </span>
                      )}
                    </td>
                    <td className="tnum" style={{ padding: '10px 14px', textAlign: 'end', fontWeight: 600 }}>
                      <bdi>{formatContractCeiling(contract.ceilingAmount, contract.currencyCode, locale)}</bdi>
                    </td>
                    <td style={{ padding: '10px 14px' }}>
                      <StatusBadge
                        value={contract.status}
                        labelMap={copy.status}
                        variant={contractStatusVariant(contract.status)}
                      />
                    </td>
                    <td style={{ padding: '10px 14px', textAlign: 'end' }}>
                      <Link
                        href={`/app/contracts/${contract.id}`}
                        style={{ fontSize: 11.5, color: 'var(--accent)', textDecoration: 'none' }}
                      >
                        {copy.colOpen} →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </TabPaneShell>
      )}
    </div>
  );
}
