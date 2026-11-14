'use client';

import { useState } from 'react';
import type { SecurityIncidentDto, IncidentSeverity, IncidentStatus } from './types';
import { IncidentUpdateForm } from './incident-update-form';

// ── Badge style maps ──────────────────────────────────────────────────────────

const SEVERITY_BADGE: Record<IncidentSeverity, string> = {
  low:      'bg-slate-100 text-slate-600',
  medium:   'bg-amber-100 text-amber-700',
  high:     'bg-orange-100 text-orange-700',
  critical: 'bg-rose-100  text-rose-700',
};

const SEVERITY_BAR: Record<IncidentSeverity, string> = {
  low:      'bg-slate-400',
  medium:   'bg-amber-400',
  high:     'bg-orange-500',
  critical: 'bg-rose-500',
};

const STATUS_BADGE: Record<IncidentStatus, string> = {
  open:      'bg-blue-100 text-blue-700',
  contained: 'bg-amber-100 text-amber-700',
  resolved:  'bg-emerald-100 text-emerald-700',
  closed:    'bg-slate-100 text-slate-500',
};

// ── GDPR 72h countdown helper ─────────────────────────────────────────────────

function Gdpr72hBadge({ deadline, status }: { deadline: string; status: IncidentStatus }) {
  const now = Date.now();
  const deadlineMs = new Date(deadline).getTime();
  const hoursLeft = Math.floor((deadlineMs - now) / 1000 / 3600);

  if (status !== 'open') {
    // Deadline passed or incident closed — show "Notified" only when past deadline
    if (deadlineMs <= now) {
      return (
        <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
          Notified
        </span>
      );
    }
    return null;
  }

  if (deadlineMs <= now) {
    return (
      <span className="rounded-full bg-rose-200 px-2.5 py-0.5 text-xs font-semibold text-rose-800">
        ⚠ GDPR deadline passed
      </span>
    );
  }

  if (hoursLeft < 24) {
    return (
      <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-700">
        ⚠ {hoursLeft}h remaining
      </span>
    );
  }

  return (
    <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-700">
      {hoursLeft}h remaining
    </span>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

export function IncidentsList({ items }: { items: SecurityIncidentDto[] }) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  if (items.length === 0) {
    return (
      <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-10 text-center">
        <p className="text-lg font-semibold text-emerald-800">No incidents recorded</p>
        <p className="mt-1 text-sm text-emerald-700">
          Use the form above to log a new security incident.
        </p>
      </div>
    );
  }

  const sorted = [...items].sort((a, b) => {
    const sevOrder: Record<IncidentSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
    const statusOrder: Record<IncidentStatus, number> = { open: 0, contained: 1, resolved: 2, closed: 3 };
    const sevDiff = (sevOrder[a.severity] ?? 9) - (sevOrder[b.severity] ?? 9);
    if (sevDiff !== 0) return sevDiff;
    return (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9);
  });

  return (
    <section className="grid gap-3">
      <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-400 px-1">
        {items.length} incident{items.length !== 1 ? 's' : ''}
      </p>
      {sorted.map((incident) => {
        const isExpanded = expandedId === incident.id;
        return (
          <article
            key={incident.id}
            className="relative overflow-hidden rounded-lg border border-slate-200 bg-white shadow-[0_4px_16px_rgba(15,23,42,0.04)]"
          >
            {/* Severity bar */}
            <div
              className={`absolute left-0 top-0 h-full w-1 ${SEVERITY_BAR[incident.severity]}`}
              aria-hidden="true"
            />

            <button
              type="button"
              onClick={() => setExpandedId(isExpanded ? null : incident.id)}
              className="w-full px-6 py-5 ps-7 text-start"
            >
              <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                {/* Left: title + badges */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em] font-semibold ${SEVERITY_BADGE[incident.severity]}`}
                    >
                      {incident.severity}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em] font-semibold ${STATUS_BADGE[incident.status]}`}
                    >
                      {incident.status}
                    </span>
                    {incident.isIsraeliSevereIncident && (
                      <span className="rounded-full bg-purple-100 px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em] font-semibold text-purple-700">
                        IL Severe
                      </span>
                    )}
                    {incident.gdpr72hDeadlineAt && (
                      <Gdpr72hBadge
                        deadline={incident.gdpr72hDeadlineAt}
                        status={incident.status}
                      />
                    )}
                  </div>

                  <p className="text-base font-semibold text-slate-900">{incident.title}</p>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                    <span>
                      Detected:{' '}
                      <span className="font-medium text-slate-700">
                        {new Date(incident.detectedAt).toLocaleString('en-GB', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </span>
                    {incident.containedAt && (
                      <span>
                        Contained:{' '}
                        <span className="font-medium text-slate-700">
                          {new Date(incident.containedAt).toLocaleDateString('en-GB')}
                        </span>
                      </span>
                    )}
                    {incident.resolvedAt && (
                      <span>
                        Resolved:{' '}
                        <span className="font-medium text-slate-700">
                          {new Date(incident.resolvedAt).toLocaleDateString('en-GB')}
                        </span>
                      </span>
                    )}
                  </div>

                  {/* Affected data type chips */}
                  {incident.affectedDataTypes.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {incident.affectedDataTypes.map((dt) => (
                        <span
                          key={dt}
                          className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-600"
                        >
                          {dt}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Right: expand chevron */}
                <span className="shrink-0 text-slate-400 transition-transform md:mt-1" aria-hidden="true">
                  {isExpanded ? '▲' : '▼'}
                </span>
              </div>
            </button>

            {/* Expanded update form */}
            {isExpanded && (
              <div className="border-t border-slate-100 px-6 py-5 ps-7">
                <IncidentUpdateForm incident={incident} />
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
