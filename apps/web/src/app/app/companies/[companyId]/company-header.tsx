/**
 * CompanyHeader + KpiStrip — design handoff Brief 1.
 *
 * Sticky header strip: breadcrumb, mono eyebrow with code, H1 + role pills,
 * one-line metadata (tax ID · country · account manager · last activity),
 * action buttons. Below the header sits the KPI strip — 4 tiles with
 * primary number, optional secondary value, and tertiary split-numbers
 * (e.g. "sales 3 / procurement 2").
 *
 * KPI tiles are clickable when populated → drill down to the relevant
 * filtered list (UX rule §8.3). When the metric is 0, the tile is muted
 * and inert.
 */

import Link from 'next/link';
import type { ReactNode } from 'react';
import type { CompanyWorkspace } from '@/lib/domain';
import { Pill, type Tone } from '@/components/pill';
import { getDir, type Dict, type Locale } from '@/lib/i18n';

type HeaderLabels = Dict['pages']['companyDetail'];

export interface CompanyHeaderKpis {
  activeRfqs: number | null;
  openQuotations: number | null;
  openSalesOrders: number | null;
  activePurchaseOrders: number | null;
  supplierOffersPending: number | null;
  receivables: string | null;
  payables: string | null;
}

interface Props {
  company: CompanyWorkspace['company'];
  kpis: CompanyHeaderKpis;
  companyId: string;
  actions: ReactNode;
  labels: HeaderLabels;
  locale: Locale;
}

export function CompanyHeader({ company, kpis, companyId, actions, labels, locale }: Props) {
  const c = company;
  const isCustomer = c.roles.includes('customer');
  const isSupplier = c.roles.includes('supplier');

  return (
    <div
      data-testid="company-header"
      className="lg:sticky"
      dir={getDir(locale)}
      style={{
        top: 0,
        zIndex: 5,
        background: 'var(--bg-surface)',
        borderBottom: '1px solid var(--border-1)',
        padding: '14px 24px 12px',
      }}
    >
      {/* Breadcrumb */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          fontSize: 11.5,
          color: 'var(--text-3)',
          marginBottom: 8,
        }}
      >
        <Link href="/app" style={{ color: 'var(--text-3)' }}>{labels.headerWorkspace}</Link>
        <Chevron rtl={locale === 'he'} />
        <Link href="/app/companies" style={{ color: 'var(--text-3)' }}>{labels.headerCompanies}</Link>
        <Chevron rtl={locale === 'he'} />
        <span style={{ color: 'var(--text-2)' }}>{c.displayName}</span>
      </div>

      {/* Eyebrow + actions row */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 auto', minWidth: 0 }}>
          <div
            className="mono"
            style={{
              fontSize: 10.5,
              color: 'var(--text-3)',
              textTransform: 'uppercase',
              letterSpacing: 0.8,
              fontWeight: 600,
              marginBottom: 4,
            }}
          >
            {labels.headerCompany}
            {c.taxId && (
              <>
                {' · '}
                <span style={{ color: 'var(--text-2)' }}>{c.taxId}</span>
              </>
            )}
          </div>

          {/* H1 + role pills + activity */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
              marginBottom: 8,
            }}
          >
            <h1
              style={{
                fontSize: 28,
                fontWeight: 600,
                lineHeight: 1.15,
                margin: 0,
                color: 'var(--text-1)',
                letterSpacing: -0.3,
              }}
            >
              {c.displayName}
            </h1>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              {isCustomer && <Pill tone="info" size="md">{labels.headerCustomer}</Pill>}
              {isSupplier && <Pill tone="purple" size="md">{labels.headerSupplier}</Pill>}
              {c.isActive ? (
                <Pill tone="success" size="md" dot>{labels.headerActive}</Pill>
              ) : (
                <Pill tone="neutral" size="md">{labels.headerInactive}</Pill>
              )}
            </div>
          </div>

          {/* One-line metadata */}
          <div
            style={{
              display: 'flex',
              gap: 14,
              alignItems: 'center',
              fontSize: 12,
              color: 'var(--text-3)',
              flexWrap: 'wrap',
            }}
          >
            {c.legalName && (
              <>
                <span>{c.legalName}</span>
                <Dot />
              </>
            )}
            {c.countryCode && (
              <>
                <span>{c.countryCode}{c.city ? ` · ${c.city}` : ''}</span>
                <Dot />
              </>
            )}
            {c.manager && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>{labels.headerAccountManager}</span>
                <span style={{ color: 'var(--text-2)' }}>{c.manager}</span>
              </span>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, alignItems: 'center', paddingTop: 18, flexShrink: 0 }}>
          {actions}
        </div>
      </div>

      {/* KPI strip */}
      <KpiStrip kpis={kpis} companyId={companyId} labels={labels} rtl={locale === 'he'} />
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   KpiStrip
   ───────────────────────────────────────────────────────────────────── */

function KpiStrip({ kpis, companyId, labels, rtl }: { kpis: CompanyHeaderKpis; companyId: string; labels: HeaderLabels; rtl: boolean }) {
  const canReadRfqs = kpis.activeRfqs !== null;
  const canReadQuotations = kpis.openQuotations !== null;
  const canReadSalesOrders = kpis.openSalesOrders !== null;
  const canReadPurchaseOrders = kpis.activePurchaseOrders !== null;
  const canReadBalances = kpis.receivables !== null && kpis.payables !== null;
  const hasOrderMetrics = canReadSalesOrders || canReadPurchaseOrders;
  const openOrders = (kpis.openSalesOrders ?? 0) + (kpis.activePurchaseOrders ?? 0);
  const balanceLabel = canReadBalances ? `${kpis.receivables} / ${kpis.payables}` : '';

  if (!canReadRfqs && !canReadQuotations && !hasOrderMetrics && !canReadBalances && !canReadPurchaseOrders) {
    return null;
  }

  return (
    <div style={{ display: 'flex', gap: 12, marginTop: 14, flexWrap: 'wrap' }}>
      {(canReadRfqs || canReadQuotations) && (
        <KpiTile
          rtl={rtl}
          label={canReadRfqs ? labels.headerOpenRfqs : labels.headerQuotations}
          primary={String(canReadRfqs ? kpis.activeRfqs : kpis.openQuotations)}
          muted={canReadRfqs ? kpis.activeRfqs === 0 : kpis.openQuotations === 0}
          href={`/app/companies/${companyId}?tab=${canReadRfqs ? 'rfqs' : 'quotations'}`}
          tertiary={canReadRfqs && canReadQuotations
            ? <SplitNum label={labels.headerQuotations} value={String(kpis.openQuotations)} tone="info" />
            : undefined}
        />
      )}
      {hasOrderMetrics && (
        <KpiTile
          rtl={rtl}
          label={labels.headerOpenOrders}
          primary={String(openOrders)}
          muted={openOrders === 0}
          href={`/app/companies/${companyId}?tab=${canReadSalesOrders ? 'orders' : 'procurement'}`}
          tertiary={
            <>
              {canReadSalesOrders && <SplitNum label={labels.headerSales} value={String(kpis.openSalesOrders)} tone="info" />}
              {canReadPurchaseOrders && <SplitNum label={labels.headerProcurement} value={String(kpis.activePurchaseOrders)} tone="purple" />}
            </>
          }
        />
      )}
      {canReadBalances && (
        <KpiTile
          rtl={rtl}
          label={labels.headerOutstandingBalance}
          primary={balanceLabel}
          muted={!kpis.receivables && !kpis.payables}
          href={`/app/companies/${companyId}?tab=settings`}
          tertiary={
            <>
              <SplitNum label={labels.headerAr} value={kpis.receivables || '—'} tone="success" />
              <SplitNum label={labels.headerAp} value={kpis.payables || '—'} tone="attention" dim />
            </>
          }
        />
      )}
      {canReadPurchaseOrders && kpis.supplierOffersPending !== null && (
        <KpiTile
          rtl={rtl}
          label={labels.headerSourcing}
          primary={String(kpis.supplierOffersPending)}
          muted={kpis.supplierOffersPending === 0}
          href={`/app/companies/${companyId}?tab=procurement`}
          tertiary={
            <SplitNum label={labels.headerOffersAwaiting} value={String(kpis.supplierOffersPending)} tone="purple" />
          }
        />
      )}
    </div>
  );
}

interface KpiTileProps {
  rtl: boolean;
  label: string;
  primary: string;
  secondary?: string;
  tertiary?: ReactNode;
  muted?: boolean;
  alert?: boolean;
  tone?: Tone;
  href?: string;
}

function KpiTile({
  rtl,
  label,
  primary,
  secondary,
  tertiary,
  muted,
  alert,
  tone = 'neutral',
  href,
}: KpiTileProps) {
  const inert = muted;
  const inner = (
    <div
      style={{
        flex: 1,
        minWidth: 200,
        height: 96,
        padding: '12px 14px',
        borderRadius: 8,
        background: 'var(--bg-surface)',
        border: alert ? `1px solid var(--tone-${tone}-bd)` : '1px solid var(--border-1)',
        cursor: inert ? 'default' : 'pointer',
        opacity: inert ? 0.6 : 1,
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        boxShadow: alert ? `inset 3px 0 0 var(--tone-${tone}-fg)` : 'none',
      }}
    >
      <div
        style={{
          fontSize: 10.5,
          color: 'var(--text-3)',
          textTransform: 'uppercase',
          letterSpacing: 0.6,
          fontWeight: 600,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <span>{label}</span>
        {!inert && <ArrowRight rtl={rtl} />}
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <span
          className="tnum"
          style={{
            fontSize: 22,
            fontWeight: 600,
            color: alert ? `var(--tone-${tone}-fg)` : 'var(--text-1)',
            lineHeight: 1,
            letterSpacing: -0.3,
          }}
        >
          {primary}
        </span>
        {secondary && (
          <span className="tnum" style={{ fontSize: 12, color: 'var(--text-3)' }}>
            {secondary}
          </span>
        )}
      </div>
      {tertiary && (
        <div
          style={{
            marginTop: 'auto',
            fontSize: 11,
            color: 'var(--text-3)',
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          {tertiary}
        </div>
      )}
    </div>
  );

  if (inert || !href) return inner;
  return (
    <Link href={href} style={{ flex: 1, minWidth: 200, textDecoration: 'none' }}>
      {inner}
    </Link>
  );
}

function SplitNum({
  label,
  value,
  tone,
  dim,
}: {
  label: string;
  value: string;
  tone?: Tone;
  dim?: boolean;
}) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 4 }}>
      <span
        style={{
          width: 6,
          height: 6,
          borderRadius: 99,
          background: `var(--tone-${tone || 'neutral'}-fg)`,
          marginInlineEnd: 2,
          transform: 'translateY(-1px)',
          display: 'inline-block',
        }}
        aria-hidden
      />
      <span style={{ color: 'var(--text-3)' }}>{label}</span>
      <span
        className="tnum"
        style={{
          color: dim ? 'var(--text-3)' : 'var(--text-1)',
          fontWeight: dim ? 400 : 600,
        }}
      >
        {value}
      </span>
    </span>
  );
}

function Chevron({ rtl }: { rtl: boolean }) {
  return (
    <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ transform: rtl ? 'rotate(180deg)' : undefined }}>
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

function ArrowRight({ rtl }: { rtl: boolean }) {
  return (
    <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="var(--text-4)" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ transform: rtl ? 'rotate(180deg)' : undefined }}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

function Dot() {
  return (
    <span
      aria-hidden
      style={{ width: 3, height: 3, borderRadius: 99, background: 'var(--text-4)' }}
    />
  );
}
