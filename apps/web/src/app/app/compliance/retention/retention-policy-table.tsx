'use client';
import { useRef, useState } from 'react';
import { runCopy, runReasons } from './retention-run-copy';
import { Button } from '@/components/button';
import { ResidualErasurePanel } from '../erasure/residual-erasure-panel';
import { categoryNames, eventNames, reasonNames, retentionCopy, type RetentionLocale } from './retention-copy';
export interface Category { id: string; action: string; event: string; period: { unit: string; value?: number } }
export interface Catalog { policyVersion: string; categories: Category[] }
interface Candidate { source: string; id: string; categoryId: string; fingerprint: string; reviewReady: boolean; reason: string; eventAt: string | null; obligationsEndedAt: string | null; deadline: string | null; evidenceRevision: number; selection: { kind: string; family: string; id: string; membershipId?: string } }
interface Hold { id: string; categoryId: string | null; subjectType: string | null; subjectId: string | null; reason: string; reviewAt: string; reviewOverdue: boolean }
interface Report { id: string; kind?: string; status: string; createdAt: string; summaryJson: { executionReady?: boolean; reasonCodes?: string[]; categories?: Array<{ categoryId?: string; id?: string; status: string; candidateCount?: number | null; scanned?: number; cleaned?: number; reviewReady?: number }> } }
const sources = ['auth_user', 'portal_membership', 'crm_contact', 'sales_intake_threads', 'sales_intake_messages', 'crm_activity_attachments', 'attachments', 'wiki_documents'] as const;
const sourceNames: Record<(typeof sources)[number], [string, string, string]> = { portal_membership: ['Portal memberships', 'Доступы пользователей портала', 'חברויות בפורטל'], auth_user: ['Users', 'Пользователи', 'משתמשים'], crm_contact: ['Contacts', 'Контакты', 'אנשי קשר'], sales_intake_threads: ['Conversations', 'Переписка', 'שיחות'], sales_intake_messages: ['Messages and drafts', 'Сообщения и черновики', 'הודעות וטיוטות'], crm_activity_attachments: ['Activity files', 'Файлы активности', 'קבצי פעילות'], attachments: ['Attachments', 'Вложения', 'קבצים מצורפים'], wiki_documents: ['Knowledge files', 'Файлы базы знаний', 'קבצי ידע'] };
const input = 'w-full min-w-0 rounded-md border border-[var(--border-2)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-1)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]';
const panel = 'min-w-0 space-y-3 rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface)] p-4';
const buttonStyle = { whiteSpace: 'normal', height: 'auto', minHeight: 32, maxWidth: '100%' } as const;
export function RetentionPolicyTable({ catalog, initialMode, actorId, locale }: { catalog: Catalog; initialMode: string; actorId: string; locale: RetentionLocale }) {
  const u = runCopy[locale];
  const [approvedReport, setApprovedReport] = useState<string | null>(null);
  const t = retentionCopy[locale], li = locale === 'en' ? 0 : locale === 'ru' ? 1 : 2;
  const label = (value: string) => categoryNames[value]?.[li] ?? reasonNames[value]?.[li] ?? runReasons[value]?.[li] ?? value;
  const [mode, setMode] = useState(initialMode), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const busyRef = useRef(false);
  const [holdTarget, setHoldTarget] = useState<Candidate | null>(null);
  const [reports, setReports] = useState<Report[] | null>(null), [reportCursor, setReportCursor] = useState<string | null>(null);
  const [holds, setHolds] = useState<Hold[] | null>(null), [holdCursor, setHoldCursor] = useState<string | null>(null), [holdCategory, setHoldCategory] = useState(''), [holdReason, setHoldReason] = useState(''), [holdDate, setHoldDate] = useState(''), [releaseReason, setReleaseReason] = useState('');
  const [source, setSource] = useState('auth_user'), [candidates, setCandidates] = useState<Candidate[] | null>(null), [cursor, setCursor] = useState<string | null>(null);
  const [editing, setEditing] = useState<Candidate | null>(null), [eventAt, setEvent] = useState(''), [endedAt, setEnded] = useState(''), [evidenceReason, setEvidenceReason] = useState(''), [confirmed, setConfirmed] = useState(false);
  const [selected, setSelected] = useState<Candidate | null>(null), [jobs, setJobs] = useState<Array<{ id: string; status: string }> | null>(null), [jobId, setJob] = useState('');
  async function request<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(`/api/compliance/retention/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) throw new Error(response.status === 403 ? t.denied : t.failed);
    return response.json() as Promise<T>;
  }
  async function act(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(''); setNotice('');
    try { await work(); } catch (failure) { setError(failure instanceof Error && failure.message === t.denied ? t.denied : t.failed); } finally { busyRef.current = false; setBusy(false); }
  }
  async function loadCandidates(next = false) {
    setSelected(null); setEditing(null); setCandidates(null);
    const result = await request<{ items: Candidate[]; nextCursor: string | null }>(`review-candidates?source=${source}${next && cursor ? `&after=${cursor}` : ''}`);
    if (!Array.isArray(result.items)) throw new Error();
    setCandidates(result.items); setCursor(result.nextCursor);
  }
  async function loadHolds(next = false) {
    setHolds(null);
    const result = await request<{ items: Hold[]; nextCursor: string | null }>(`holds${next && holdCursor ? `?after=${holdCursor}` : ''}`);
    if (!Array.isArray(result.items)) throw new Error();
    setHolds(result.items); setHoldCursor(result.nextCursor);
  }
  async function loadReports(next = false) {
    setReports(null); setApprovedReport(null);
    const result = await request<{ items: Report[]; nextCursor: string | null }>(`reports${next && reportCursor ? `?after=${reportCursor}` : ''}`);
    if (!Array.isArray(result.items)) throw new Error();
    setReports(result.items); setReportCursor(result.nextCursor);
  }
  const date = (value: string | null) => value ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value)) : t.unknown;
  return <div className="min-w-0 space-y-5" aria-busy={busy}>
    {error && <p role="alert" className="rounded-md border border-[var(--border-2)] p-3">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {busy && <p role="status">{t.pending}</p>}
    <section className={panel} aria-label={t.state}>
      <p>{t.version}: <bdi>{catalog.policyVersion}</bdi> · {t.state}: <strong>{label(mode)}</strong></p>
      <div className="flex flex-wrap gap-2"><Button disabled={busy} style={buttonStyle} onClick={() => void act(async () => { await request('preview', { policyVersion: catalog.policyVersion }); await loadReports(); })}>{t.preview}</Button>
        <Button disabled={busy} style={buttonStyle} onClick={() => void act(async () => { const result = await request<{ mode: string }>('execution/pause', { policyVersion: catalog.policyVersion }); setMode(result.mode ?? 'paused'); })}>{t.pause}</Button></div>
      <div className="overflow-x-auto"><table className="w-full text-start text-sm"><thead><tr>{[t.category, t.action, t.event, t.period].map(value => <th key={value} className="p-2 text-start font-medium">{value}</th>)}</tr></thead><tbody>{catalog.categories.map(category => <tr key={category.id} className="border-t border-[var(--border-1)]"><td className="p-2">{label(category.id)}</td><td className="p-2">{t[category.action as keyof typeof t] ?? category.action}</td><td className="p-2">{eventNames[category.event]?.[li] ?? category.event}</td><td className="p-2">{category.id === 'protected_business_evidence' ? t.annual : `${category.period.value ?? ''} ${t[category.period.unit as keyof typeof t] ?? category.period.unit}`}</td></tr>)}</tbody></table></div>
    </section>
    <section className={panel}><h2 className="text-lg font-semibold">{t.reports}</h2><Button disabled={busy} onClick={() => void act(() => loadReports())}>{t.load}</Button>
      {reports?.length === 0 && <p>{t.noReports}</p>}{reports?.map(report => <div key={report.id} className="space-y-2 border-t border-[var(--border-1)] pt-3">
        <p><bdi className="break-all">{report.id}</bdi> · {date(report.createdAt)} · {report.status === 'blocked' ? u.blocked : report.status === 'failed' ? u.failed : label(report.status)}</p>
        {report.status === 'incomplete' && <p className="text-sm">{u.counts}</p>}
        <ul className="list-inside list-disc">{report.summaryJson.categories?.map((category, index) => <li key={category.categoryId ?? category.id ?? index}>{label(category.categoryId ?? category.id ?? '')}: {label(category.status)} · {category.candidateCount ?? t.unknown}{category.scanned !== undefined && <> · {u.scanned}: {category.scanned} · {u.review}: {category.reviewReady ?? 0} · {u.cleaned}: {category.cleaned ?? 0}</>}</li>)}</ul>
        {report.summaryJson.categories?.some(c => c.categoryId === 'diagnostic_logs' && c.status === 'managed_separately') && <p className="text-sm">{u.hostManual}</p>}
        {!!report.summaryJson.reasonCodes?.length && <div className="text-sm"><p>{u.reasons}:</p><ul className="list-inside list-disc">{report.summaryJson.reasonCodes.map(code => <li className="break-words" key={code}>{code === 'host_installation_and_candidate_review_required' ? u.host : code.startsWith('journal_') || code === 'historical_replay_exclusions' ? u.journal : label(code)}</li>)}</ul></div>}
        {report.kind !== 'sweep' && ['incomplete', 'failed'].includes(report.status) && <Button disabled={busy} style={buttonStyle} onClick={() => void act(async () => { await request('preview', { policyVersion: catalog.policyVersion, reportId: report.id }); await loadReports(); })}>{u.resume}</Button>}
        {report.kind !== 'sweep' && report.status === 'complete' && report.summaryJson.executionReady === true && <div className="space-y-2"><label className="flex items-start gap-2"><input type="checkbox" disabled={busy} checked={approvedReport === report.id} onChange={event => setApprovedReport(event.target.checked ? report.id : null)} /><span>{u.confirm}</span></label><Button style={buttonStyle} disabled={busy || approvedReport !== report.id} onClick={() => void act(async () => { const result = await request<{ mode: string }>('execution/activate', { policyVersion: catalog.policyVersion, reportId: report.id, ownerConfirmed: true }); setMode(result.mode); setApprovedReport(null); await loadReports(); })}>{u.activate}</Button></div>}
      </div>)}
      {reportCursor && <Button disabled={busy} onClick={() => void act(() => loadReports(true))}>{t.more}</Button>}
    </section>
    <section className={panel}><h2 className="text-lg font-semibold">{t.holds}</h2><Button disabled={busy} onClick={() => void act(() => loadHolds())}>{t.load}</Button>
      <form className="grid gap-3 md:grid-cols-2" onSubmit={event => { event.preventDefault(); void act(async () => { await request('holds', { policyVersion: catalog.policyVersion, ...(holdCategory ? { categoryId: holdCategory } : {}), ...(holdTarget ? { categoryId: holdTarget.categoryId, subjectType: holdTarget.source, subjectId: holdTarget.id } : {}), reason: holdReason, reviewAt: new Date(`${holdDate}T23:59:59Z`).toISOString() }); setHoldReason(''); setMode('paused'); setSelected(null); setCandidates(null); await loadHolds(); }); }}>
        <label>{t.scope}{holdTarget && <p className="break-all"><bdi>{holdTarget.id}</bdi><button type="button" onClick={() => setHoldTarget(null)}>{t.cancel}</button></p>}<select className={input} value={holdCategory} disabled={busy || !!holdTarget} onChange={event => setHoldCategory(event.target.value)}><option value="">{t.all}</option>{catalog.categories.map(category => <option key={category.id} value={category.id}>{label(category.id)}</option>)}</select></label>
        <label>{t.until}<input required className={input} type="date" value={holdDate} disabled={busy} onChange={event => setHoldDate(event.target.value)} /></label>
        <label className="md:col-span-2">{t.reason}<input required maxLength={500} className={input} value={holdReason} disabled={busy} onChange={event => setHoldReason(event.target.value)} /></label><Button disabled={busy} type="submit" style={buttonStyle}>{t.createHold}</Button>
      </form>
      {holds?.length === 0 && <p>{t.noHolds}</p>}{holds && holds.length > 0 && <label className="block">{t.releaseReason}<input className={input} maxLength={500} value={releaseReason} disabled={busy} onChange={event => setReleaseReason(event.target.value)} /></label>}
      {holds?.map(hold => <div key={hold.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-1)] pt-3"><div><p>{hold.categoryId ? label(hold.categoryId) : t.all}: {hold.reason}</p>{hold.subjectId && <p><bdi>{hold.subjectType}: {hold.subjectId}</bdi></p>}<p>{date(hold.reviewAt)} {hold.reviewOverdue && `— ${t.overdue}`}</p></div><Button disabled={busy || !releaseReason.trim()} onClick={() => void act(async () => { await request(`holds/${hold.id}/release`, { policyVersion: catalog.policyVersion, reason: releaseReason }); setSelected(null); setCandidates(null); setMode('paused'); await loadHolds(); })}>{t.release}</Button></div>)}
      {holdCursor && <Button disabled={busy} onClick={() => void act(() => loadHolds(true))}>{t.more}</Button>}
    </section>
    <section className={panel}><h2 className="text-lg font-semibold">{t.review}</h2><div className="flex flex-wrap items-end gap-3"><label className="min-w-0 flex-1">{t.source}<select className={input} disabled={busy} value={source} onChange={event => { setSource(event.target.value); setCandidates(null); setCursor(null); setEditing(null); setSelected(null); }}>{sources.map(value => <option key={value} value={value}>{sourceNames[value][li]}</option>)}</select></label><Button disabled={busy} onClick={() => void act(() => loadCandidates())}>{t.load}</Button></div>
      {candidates?.length === 0 && <p>{t.empty}</p>}
      {candidates?.map(candidate => <div key={candidate.id} className="space-y-2 border-t border-[var(--border-1)] pt-3"><p className="break-all"><bdi>{candidate.id}</bdi></p><p>{label(candidate.reason)} · {t.deadline}: {date(candidate.deadline)}</p><p>{t.event}: {date(candidate.eventAt)} · {t.obligations}: {date(candidate.obligationsEndedAt)}</p><div className="flex flex-wrap gap-2"><Button disabled={busy || candidate.reason === 'active_subject'} style={buttonStyle} onClick={() => { setSelected(null); setEditing(candidate); setEvent(candidate.eventAt?.slice(0, 10) ?? ''); setEnded(candidate.obligationsEndedAt?.slice(0, 10) ?? ''); setEvidenceReason(''); setConfirmed(false); }}>{t.record}</Button><Button disabled={busy} style={buttonStyle} onClick={() => { setHoldTarget(candidate); setHoldCategory(candidate.categoryId); }}>{t.createHold}</Button><Button disabled={busy || !candidate.reviewReady} style={buttonStyle} onClick={() => { setEditing(null); setSelected(candidate); setJob(''); }}>{t.select}</Button></div></div>)}
      {cursor && <Button disabled={busy} onClick={() => void act(() => loadCandidates(true))}>{t.more}</Button>}
      {editing && <form className="grid gap-3 border-t border-[var(--border-1)] pt-4 sm:grid-cols-2" onSubmit={event => { event.preventDefault(); void act(async () => { await request('review-evidence', { policyVersion: catalog.policyVersion, source: editing.source, subjectId: editing.id, fingerprint: editing.fingerprint, revision: editing.evidenceRevision, eventAt: new Date(`${eventAt}T00:00:00Z`).toISOString(), obligationsEndedAt: new Date(`${endedAt}T00:00:00Z`).toISOString(), reason: evidenceReason, obligationsConfirmed: confirmed }); setEditing(null); await loadCandidates(); setNotice(t.saved); }); }}>
        <p className="break-all sm:col-span-2"><bdi>{editing.id}</bdi></p><label>{t.event}<input required type="date" className={input} disabled={busy} value={eventAt} onChange={event => setEvent(event.target.value)} /></label><label>{t.obligations}<input required type="date" className={input} disabled={busy} value={endedAt} onChange={event => setEnded(event.target.value)} /></label><label className="sm:col-span-2">{t.reason}<input required maxLength={500} className={input} disabled={busy} value={evidenceReason} onChange={event => setEvidenceReason(event.target.value)} /></label><label className="flex gap-2 sm:col-span-2"><input required type="checkbox" disabled={busy} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /><span>{t.confirm}</span></label><Button type="submit" disabled={busy || !confirmed} style={buttonStyle}>{t.save}</Button><Button type="button" disabled={busy} onClick={() => setEditing(null)}>{t.cancel}</Button>
      </form>}
      {selected && <div className="space-y-3 border-t border-[var(--border-1)] pt-4"><p>{t.selection} <bdi className="break-all">{selected.selection.family}: {selected.id}</bdi></p><p>{t.noJob}</p><Button disabled={busy} onClick={() => void act(async () => { const response = await fetch('/api/compliance/erasure'); if (!response.ok) throw new Error(); const payload = await response.json(); if (!Array.isArray(payload.items)) throw new Error(); setJobs(payload.items.filter((job: { status: string }) => job.status !== 'in_progress')); })}>{t.jobs}</Button><label className="block">{t.job}<select value={jobId} disabled={busy} className={input} onChange={event => setJob(event.target.value)}><option value="">{t.choose}</option>{jobs?.map(job => <option key={job.id} value={job.id}>{job.id}</option>)}</select></label>{jobId && <ResidualErasurePanel key={`${jobId}:${selected.id}`} jobId={jobId} actorId={actorId} initialTarget={selected.selection} />}</div>}
    </section>
  </div>;
}
