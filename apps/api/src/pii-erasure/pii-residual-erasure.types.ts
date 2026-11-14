import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

export const RESIDUAL_FIELDS = {
  sales_rfqs: ['requesterContactName', 'notes', 'nextAction'],
  sales_intake_messages: ['senderLogin', 'preparerLogin', 'editorLogin', 'approverLogin', 'senderText', 'bodyText'],
  sales_intake_threads: ['subject', 'senderText', 'latestMessagePreview'],
  crm_activities: ['title', 'body', 'createdBy'],
  ai_interaction_logs: ['question', 'answer'],
} as const;
export type ResidualFamily = keyof typeof RESIDUAL_FIELDS;
export const CURRENT_TEXT_KIND = 'current_text/v1';
/** Native text redaction and offline historical export share the exact nullability contract. */
export function residualFieldNullable(family: string, field: string, current: boolean): boolean {
  const nullable = ['requesterContactName', 'notes', 'nextAction', 'senderLogin', 'preparerLogin', 'editorLogin', 'approverLogin', 'senderText', 'subject', 'latestMessagePreview', 'body'];
  if (!current) return nullable.includes(field);
  if (family === 'support_ticket_messages') return false;
  if (family === 'support_tickets') return ['description', 'assignedToName'].includes(field);
  if (family === 'tasks') return !['title', 'nextAction', 'waitingReason', 'waitingPartyName'].includes(field);
  return nullable.includes(field) || field === 'customerMessage';
}
export const CURRENT_TEXT_POLICY = 'confirmed-current-text/v1';
export const CURRENT_TEXT_FIELDS = {
  ...RESIDUAL_FIELDS,
  sales_quotations: ['notes', 'customerMessage'],
  tasks: ['title', 'notes', 'nextAction', 'waitingReason', 'exceptionReason', 'assigneeName', 'creatorName', 'executorName', 'waitingPartyName'],
  support_tickets: ['subject', 'description', 'createdByName', 'assignedToName'],
  support_ticket_messages: ['body', 'authorName'],
  user_saved_views: [],
} as const;
export type CurrentTextFamily = keyof typeof CURRENT_TEXT_FIELDS;
export interface CurrentTextTarget extends Omit<ResidualTarget, 'family'> {
  family: CurrentTextFamily;
  effect: 'field-redaction' | 'private-view-deletion';
  sourceDigest?: string;
}
export interface CurrentTextSelection { kind: typeof CURRENT_TEXT_KIND; idempotencyKey: string; targets: CurrentTextTarget[] }
export function isCurrentTextSelection(value: unknown): boolean {
  return !!value && typeof value === 'object' && (value as { kind?: unknown }).kind === CURRENT_TEXT_KIND;
}
export function parseCurrentTextSelection(input: unknown): CurrentTextSelection {
  const body = object(input); keys(body, ['kind', 'idempotencyKey', 'targets']);
  if (body.kind !== CURRENT_TEXT_KIND || typeof body.idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(body.idempotencyKey)
    || !Array.isArray(body.targets) || !body.targets.length) return invalid();
  const seen = new Set<string>();
  const targets = body.targets.map((value): CurrentTextTarget => {
    const t = object(value); keys(t, ['family', 'id', 'subjectConfirmed', 'notEvidence', 'contactId', 'effect', 'sourceDigest', 'fields']);
    if (typeof t.family !== 'string' || !Object.prototype.hasOwnProperty.call(CURRENT_TEXT_FIELDS, t.family)
      || typeof t.id !== 'string' || !UUID.test(t.id) || t.subjectConfirmed !== true || t.notEvidence !== true || !Array.isArray(t.fields)) return invalid();
    if (t.contactId !== undefined && (typeof t.contactId !== 'string' || !UUID.test(t.contactId))) return invalid();
    const family = t.family as CurrentTextFamily, key = `${family}:${t.id}`;
    if (seen.has(key)) return invalid(); seen.add(key);
    if (family === 'user_saved_views') {
      if (t.effect !== 'private-view-deletion' || t.fields.length || typeof t.sourceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(t.sourceDigest)) return invalid();
      return { family, id: t.id, subjectConfirmed: true, notEvidence: true, effect: t.effect, sourceDigest: t.sourceDigest, fields: [] };
    }
    if (t.effect !== 'field-redaction' || t.sourceDigest !== undefined || !t.fields.length) return invalid();
    const names = new Set<string>();
    const fields = t.fields.map((value): ResidualFieldSelection => {
      const f = object(value); keys(f, ['field', 'sourceDigest', 'wholeField', 'spans']);
      if (typeof f.field !== 'string' || !(CURRENT_TEXT_FIELDS[family] as readonly string[]).includes(f.field) || names.has(f.field)
        || typeof f.sourceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(f.sourceDigest)) return invalid();
      names.add(f.field);
      if (f.wholeField === true && f.spans === undefined) return { field: f.field, sourceDigest: f.sourceDigest, wholeField: true };
      if (f.wholeField !== undefined || !Array.isArray(f.spans) || !f.spans.length || f.field.endsWith('Name') || f.field.endsWith('Login')) return invalid();
      const spans = f.spans.map(value => {
        const r = object(value); keys(r, ['start', 'end']);
        if (!Number.isSafeInteger(r.start) || !Number.isSafeInteger(r.end) || Number(r.start) < 0 || Number(r.end) <= Number(r.start)) return invalid();
        return { start: Number(r.start), end: Number(r.end) };
      }).sort((a, b) => a.start - b.start);
      if (spans.some((r, i) => i > 0 && r.start < spans[i - 1]!.end)) return invalid();
      return { field: f.field, sourceDigest: f.sourceDigest, spans };
    }).sort((a, b) => a.field.localeCompare(b.field));
    return { family, id: t.id, subjectConfirmed: true, notEvidence: true, effect: t.effect, fields,
      ...(t.contactId ? { contactId: t.contactId as string } : {}) };
  }).sort((a, b) => `${a.family}:${a.id}`.localeCompare(`${b.family}:${b.id}`));
  return { kind: CURRENT_TEXT_KIND, idempotencyKey: body.idempotencyKey, targets };
}
export interface ResidualFieldSelection {
  field: string;
  sourceDigest: string;
  wholeField?: true;
  spans?: Array<{ start: number; end: number }>;
}
export interface ResidualTarget {
  family: ResidualFamily;
  id: string;
  subjectConfirmed: true;
  notEvidence: true;
  contactId?: string;
  fields: ResidualFieldSelection[];
}
export interface ResidualSelection { idempotencyKey: string; targets: ResidualTarget[] }
export const RESIDUAL_POLICY = 'confirmed-personal-fields-preserve-evidence/v1';
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function residualDigest(value: unknown): string { return createHash('sha256').update(JSON.stringify(value) ?? 'null').digest('hex'); }
const invalid = (): never => { throw new BadRequestException('Invalid residual selection'); };
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: string[]) { if (Object.keys(value).some(key => !allowed.includes(key))) invalid(); }
export function parseResidualSelection(input: unknown): ResidualSelection {
  const body = object(input); keys(body, ['idempotencyKey', 'targets']);
  if (typeof body.idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(body.idempotencyKey)
    || !Array.isArray(body.targets) || !body.targets.length || body.targets.length > 50) return invalid();
  let spans = 0;
  const seen = new Set<string>();
  const targets = body.targets.map(value => {
    const target = object(value); keys(target, ['family', 'id', 'subjectConfirmed', 'notEvidence', 'contactId', 'fields']);
    if (typeof target.family !== 'string' || !Object.prototype.hasOwnProperty.call(RESIDUAL_FIELDS, target.family)
      || typeof target.id !== 'string' || !UUID.test(target.id) || target.subjectConfirmed !== true || target.notEvidence !== true
      || !Array.isArray(target.fields) || !target.fields.length || target.fields.length > 6) return invalid();
    const family = target.family as ResidualFamily;
    const key = `${family}:${target.id}`; if (seen.has(key)) return invalid(); seen.add(key);
    if (target.contactId !== undefined && (typeof target.contactId !== 'string' || !UUID.test(target.contactId))) return invalid();
    const names = new Set<string>();
    const fields = target.fields.map(item => {
      const field = object(item); keys(field, ['field', 'sourceDigest', 'wholeField', 'spans']);
      if (typeof field.field !== 'string' || !(RESIDUAL_FIELDS[family] as readonly string[]).includes(field.field) || names.has(field.field)
        || typeof field.sourceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(field.sourceDigest)) return invalid();
      names.add(field.field);
      if (field.wholeField === true && field.spans === undefined) return { field: field.field, sourceDigest: field.sourceDigest, wholeField: true as const };
      if (field.field === 'requesterContactName' || field.field.endsWith('Login')) return invalid();
      if (field.wholeField !== undefined || !Array.isArray(field.spans) || !field.spans.length) return invalid();
      const ranges = field.spans.map(range => {
        const pair = object(range); keys(pair, ['start', 'end']);
        if (!Number.isSafeInteger(pair.start) || !Number.isSafeInteger(pair.end) || Number(pair.start) < 0 || Number(pair.end) <= Number(pair.start)) return invalid();
        return { start: Number(pair.start), end: Number(pair.end) };
      }).sort((a, b) => a.start - b.start);
      spans += ranges.length; if (spans > 200 || ranges.some((range, index) => index > 0 && range.start < ranges[index - 1]!.end)) return invalid();
      return { field: field.field, sourceDigest: field.sourceDigest, spans: ranges };
    }).sort((a, b) => a.field.localeCompare(b.field));
    return { family, id: target.id, subjectConfirmed: true as const, notEvidence: true as const,
      ...(target.contactId ? { contactId: target.contactId as string } : {}), fields };
  }).sort((a, b) => `${a.family}:${a.id}`.localeCompare(`${b.family}:${b.id}`));
  return { idempotencyKey: body.idempotencyKey, targets };
}
export function redactResidualValue(value: string | null, field: ResidualFieldSelection, nullable: boolean): string | null {
  if (residualDigest(value) !== field.sourceDigest) throw new BadRequestException('Source field changed; review again');
  if (field.wholeField) return nullable ? null : '[Erased]';
  if (value === null) return invalid();
  const chars = Array.from(value), ranges = field.spans ?? [];
  if (ranges.some(range => range.end > chars.length)) return invalid();
  for (const range of [...ranges].reverse()) chars.splice(range.start, range.end - range.start, '[Erased]');
  return chars.join('');
}

// A separate versioned kind keeps legacy field operations byte-for-byte compatible.
export const IDENTITY_OPERATION_KIND = 'staff_contact/v1';
/** JSONB may reorder object keys. Arrays and JSON's undefined semantics stay intact. */
export function identityDigest(value: unknown): string {
  const serialized = JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === 'bigint' || typeof item === 'function' || typeof item === 'symbol'
      || (typeof item === 'number' && !Number.isFinite(item))) throw new BadRequestException('Invalid identity digest value');
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    }
    return item;
  });
  return createHash('sha256').update(serialized ?? 'null').digest('hex');
}
export const IDENTITY_FIELDS = { auth_users: ['position'], crm_contacts: ['positionTitle', 'notes'] } as const;
export interface IdentityTarget {
  family: keyof typeof IDENTITY_FIELDS;
  id: string;
  subjectConfirmed: true;
  notEvidence: true;
  effect: 'field-redaction' | 'identity-erasure';
  fields: ResidualFieldSelection[];
  sourceDigest?: string;
  privateCaches?: Array<{ id: string; sourceDigest: string; notEvidence: true }>;
}
export interface IdentitySelection { kind: typeof IDENTITY_OPERATION_KIND; idempotencyKey: string; targets: IdentityTarget[] }
export function isIdentitySelection(value: unknown): boolean {
  return !!value && typeof value === 'object' && (value as { kind?: unknown }).kind === IDENTITY_OPERATION_KIND;
}
export function parseIdentitySelection(input: unknown): IdentitySelection {
  const body = object(input); keys(body, ['kind', 'idempotencyKey', 'targets']);
  if (body.kind !== IDENTITY_OPERATION_KIND || typeof body.idempotencyKey !== 'string'
    || !/^[A-Za-z0-9_-]{8,128}$/.test(body.idempotencyKey) || !Array.isArray(body.targets) || !body.targets.length) return invalid();
  const seen = new Set<string>();
  const digest = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  const targets = body.targets.map((value): IdentityTarget => {
    const t = object(value); keys(t, ['family', 'id', 'subjectConfirmed', 'notEvidence', 'effect', 'fields', 'sourceDigest', 'privateCaches']);
    if ((t.family !== 'auth_users' && t.family !== 'crm_contacts') || typeof t.id !== 'string' || !UUID.test(t.id)
      || t.subjectConfirmed !== true || t.notEvidence !== true || !Array.isArray(t.fields)) return invalid();
    const key = `${t.family}:${t.id}`; if (seen.has(key)) return invalid(); seen.add(key);
    if (t.effect === 'identity-erasure') {
      if (t.family !== 'auth_users' || t.fields.length || !digest(t.sourceDigest) || !Array.isArray(t.privateCaches)) return invalid();
      const cacheIds = new Set<string>();
      const privateCaches = t.privateCaches.map(value => {
        const c = object(value); keys(c, ['id', 'sourceDigest', 'notEvidence']);
        if (typeof c.id !== 'string' || !UUID.test(c.id) || cacheIds.has(c.id) || !digest(c.sourceDigest) || c.notEvidence !== true) return invalid();
        cacheIds.add(c.id); return { id: c.id, sourceDigest: c.sourceDigest, notEvidence: true as const };
      }).sort((a, b) => a.id.localeCompare(b.id));
      return { family: t.family, id: t.id, effect: t.effect, subjectConfirmed: true, notEvidence: true, fields: [], sourceDigest: t.sourceDigest, privateCaches };
    }
    if (t.effect !== 'field-redaction' || t.sourceDigest !== undefined || t.privateCaches !== undefined || !t.fields.length) return invalid();
    const names = new Set<string>();
    const fields = t.fields.map(value => {
      const f = object(value); keys(f, ['field', 'sourceDigest', 'wholeField', 'spans']);
      if (typeof f.field !== 'string' || !(IDENTITY_FIELDS[t.family as keyof typeof IDENTITY_FIELDS] as readonly string[]).includes(f.field)
        || names.has(f.field) || !digest(f.sourceDigest)) return invalid();
      names.add(f.field);
      if (f.wholeField === true && f.spans === undefined) return { field: f.field, sourceDigest: f.sourceDigest, wholeField: true as const };
      if (f.field !== 'notes' || f.wholeField !== undefined || !Array.isArray(f.spans) || !f.spans.length) return invalid();
      const spans = f.spans.map(value => {
        const r = object(value); keys(r, ['start', 'end']);
        if (!Number.isSafeInteger(r.start) || !Number.isSafeInteger(r.end) || Number(r.start) < 0 || Number(r.end) <= Number(r.start)) return invalid();
        return { start: Number(r.start), end: Number(r.end) };
      }).sort((a, b) => a.start - b.start);
      if (spans.some((r, i) => i > 0 && r.start < spans[i - 1]!.end)) return invalid();
      return { field: f.field, sourceDigest: f.sourceDigest, spans };
    }).sort((a, b) => a.field.localeCompare(b.field));
    return { family: t.family, id: t.id, effect: t.effect, subjectConfirmed: true, notEvidence: true, fields };
  }).sort((a, b) => `${a.family}:${a.id}`.localeCompare(`${b.family}:${b.id}`));
  return { kind: IDENTITY_OPERATION_KIND, idempotencyKey: body.idempotencyKey, targets };
}

export const PORTAL_OPERATION_KIND = 'portal_subject/v1';
export interface PortalErasureTarget {
  portalUserId: string;
  membershipId: string;
  subjectConfirmed: true;
  sourceDigest: string;
}
export interface PortalErasureSelection { kind: typeof PORTAL_OPERATION_KIND; idempotencyKey: string; targets: PortalErasureTarget[] }
export function isPortalSelection(value: unknown): boolean {
  return !!value && typeof value === 'object' && (value as { kind?: unknown }).kind === PORTAL_OPERATION_KIND;
}
export function parsePortalSelection(input: unknown): PortalErasureSelection {
  const body = object(input); keys(body, ['kind', 'idempotencyKey', 'targets']);
  if (body.kind !== PORTAL_OPERATION_KIND || typeof body.idempotencyKey !== 'string'
    || !/^[A-Za-z0-9_-]{8,128}$/.test(body.idempotencyKey) || !Array.isArray(body.targets) || !body.targets.length) return invalid();
  const seen = new Set<string>();
  const targets = body.targets.map((value): PortalErasureTarget => {
    const t = object(value); keys(t, ['portalUserId', 'membershipId', 'subjectConfirmed', 'sourceDigest']);
    if (typeof t.portalUserId !== 'string' || !UUID.test(t.portalUserId) || typeof t.membershipId !== 'string' || !UUID.test(t.membershipId)
      || t.subjectConfirmed !== true || typeof t.sourceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(t.sourceDigest) || seen.has(t.portalUserId)) return invalid();
    seen.add(t.portalUserId);
    return { portalUserId: t.portalUserId, membershipId: t.membershipId, subjectConfirmed: true, sourceDigest: t.sourceDigest };
  }).sort((a, b) => a.portalUserId.localeCompare(b.portalUserId));
  return { kind: PORTAL_OPERATION_KIND, idempotencyKey: body.idempotencyKey, targets };
}

export const MESSENGER_OPERATION_KIND = 'messenger_subject/v1';
export interface MessengerErasureTarget {
  family: 'messenger_user_links' | 'crm_company_channels';
  id: string;
  subjectConfirmed: true;
  sourceDigest: string;
  effect: 'identity-erasure' | 'field-redaction';
  fields: ResidualFieldSelection[];
}
export function isMessengerSelection(value: unknown): boolean {
  return !!value && typeof value === 'object' && (value as { kind?: unknown }).kind === MESSENGER_OPERATION_KIND;
}
export function parseMessengerSelection(input: unknown) {
  const body = object(input); keys(body, ['kind', 'idempotencyKey', 'targets']);
  if (body.kind !== MESSENGER_OPERATION_KIND || typeof body.idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(body.idempotencyKey)
    || !Array.isArray(body.targets) || !body.targets.length) return invalid();
  const seen = new Set<string>();
  const targets = body.targets.map((value): MessengerErasureTarget => {
    const t = object(value); keys(t, ['family', 'id', 'subjectConfirmed', 'sourceDigest', 'effect', 'fields']);
    if ((t.family !== 'messenger_user_links' && t.family !== 'crm_company_channels') || typeof t.id !== 'string' || !UUID.test(t.id)
      || t.subjectConfirmed !== true || typeof t.sourceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(t.sourceDigest) || !Array.isArray(t.fields)) return invalid();
    const key = `${t.family}:${t.id}`; if (seen.has(key)) return invalid(); seen.add(key);
    if (t.effect === 'identity-erasure' && t.fields.length === 0) return { family: t.family, id: t.id, subjectConfirmed: true, sourceDigest: t.sourceDigest, effect: t.effect, fields: [] };
    if (t.effect !== 'field-redaction' || t.family !== 'crm_company_channels' || t.fields.length !== 1) return invalid();
    const f = object(t.fields[0]); keys(f, ['field', 'sourceDigest', 'spans', 'wholeField']);
    if (f.field !== 'label' || typeof f.sourceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(f.sourceDigest)) return invalid();
    let field: ResidualFieldSelection;
    if (f.wholeField === true && f.spans === undefined) field = { field: 'label', sourceDigest: f.sourceDigest, wholeField: true };
    else {
      if (f.wholeField !== undefined || !Array.isArray(f.spans) || !f.spans.length) return invalid();
      const spans = f.spans.map(value => {
        const r = object(value); keys(r, ['start', 'end']);
        if (!Number.isSafeInteger(r.start) || !Number.isSafeInteger(r.end) || Number(r.start) < 0 || Number(r.end) <= Number(r.start)) return invalid();
        return { start: Number(r.start), end: Number(r.end) };
      }).sort((a, b) => a.start - b.start);
      if (spans.some((r, i) => i > 0 && r.start < spans[i - 1]!.end)) return invalid();
      field = { field: 'label', sourceDigest: f.sourceDigest, spans };
    }
    return { family: t.family, id: t.id, subjectConfirmed: true, sourceDigest: t.sourceDigest, effect: t.effect, fields: [field] };
  }).sort((a, b) => `${a.family}:${a.id}`.localeCompare(`${b.family}:${b.id}`));
  return { kind: MESSENGER_OPERATION_KIND, idempotencyKey: body.idempotencyKey, targets };
}
