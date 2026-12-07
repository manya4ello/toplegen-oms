import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isHumanPrincipal, type AuthUser } from '../auth/auth.types';

export type QualitySourceKind = 'claim' | 'inventory_movement' | 'support_ticket' | 'audit' | 'software_defect';
export type QualityOutcome = 'effective' | 'ineffective' | 'insufficient';
export type QualityStart = {
  action: 'start'; sourceKind: QualitySourceKind; reference: string; containment: string; customerImpact: string;
};
export type QualityPlan = { cause: string; similarCases: string; measure: string; criterion: string };
export type QualityCommand = QualityStart
  | ({ action: 'plan'; revision: number; dueDate: string } & QualityPlan)
  | { action: 'not_required'; revision: number; rationale: string; sourceReviewed?: boolean }
  | { action: 'verify'; revision: number; outcome: QualityOutcome; observation: string; nextDueDate?: string; sourceReviewed?: boolean };
export type QualityRecord = {
  revision: number; phase: 'assessment' | 'planned' | 'rework' | 'closed';
  sourceKind: QualitySourceKind; reference: string; label: string; containment: string; customerImpact: string;
  plan?: QualityPlan; rationale?: string; externalSourceReviewed?: boolean;
  review?: { outcome: QualityOutcome; observation: string; at: string; actorId: string; actorName: string };
};

function field(value: unknown, name: string, max = 4000): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new BadRequestException(`Invalid or missing corrective-action field: ${name}`);
  }
  return value.trim();
}

function futureDate(value: unknown, now: Date): Date {
  const raw = field(value, 'dueDate', 40);
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime()) || date.getTime() <= now.getTime()) {
    throw new BadRequestException('Provide a future date for follow-up');
  }
  return date;
}

export async function resolveQualitySource(sourceKind: QualitySourceKind, reference: string, tenantId: string, actor: AuthUser, tx: Prisma.TransactionClient) {
  if (sourceKind === 'claim' || sourceKind === 'inventory_movement' || sourceKind === 'support_ticket') {
    const permission = sourceKind === 'claim' ? 'claim.read' : sourceKind === 'inventory_movement' ? 'inventory.read' : 'dashboard.read';
    if (!actor.permissions.includes(permission)) throw new ForbiddenException('Permission to read the source is required');
    const byId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(reference) ? [{ id: reference }] : [];
    let source: { id: string; label: string } | undefined;
    if (sourceKind === 'claim') {
      const row = await tx.claim.findFirst({ where: { tenantId, OR: [...byId, { claimNo: reference }] }, select: { id: true, claimNo: true } });
      if (row) source = { id: row.id, label: row.claimNo };
    } else if (sourceKind === 'inventory_movement') {
      const row = await tx.logInventoryMovement.findFirst({ where: { tenantId, OR: [...byId, { movementNo: reference }] }, select: { id: true, movementNo: true } });
      if (row) source = { id: row.id, label: row.movementNo };
    } else {
      const row = await tx.supportTicket.findFirst({ where: { tenantId, OR: [...byId, { ticketNo: reference }] }, select: { id: true, ticketNo: true } });
      if (row) source = { id: row.id, label: row.ticketNo };
    }
    if (!source) throw new NotFoundException('Quality source not found');
    return { reference: source.id, label: source.label };
  }
  if (sourceKind !== 'audit' && sourceKind !== 'software_defect') throw new BadRequestException('Unknown quality source');
  return { reference, label: reference };
}

export async function startQuality(input: QualityStart, tenantId: string, actor: AuthUser, tx: Prisma.TransactionClient): Promise<QualityRecord> {
  if (!input || input.action !== 'start') throw new BadRequestException('Start with an assessment');
  const reference = field(input.reference, 'reference', 500);
  const source = await resolveQualitySource(input.sourceKind, reference, tenantId, actor, tx);
  return { revision: 1, phase: 'assessment', sourceKind: input.sourceKind, ...source,
    containment: field(input.containment, 'containment'), customerImpact: field(input.customerImpact, 'customerImpact') };
}

export function canReviewQuality(actor: AuthUser, assigneeId: string | null, kind: QualitySourceKind) {
  if (!isHumanPrincipal(actor.principalType) || !actor.permissions.includes('tasks.write')) return false;
  if (actor.id !== assigneeId && !actor.permissions.includes('tasks.oversee')) return false;
  return kind === 'claim' ? actor.permissions.includes('claim.read')
    : kind === 'inventory_movement' ? actor.permissions.includes('inventory.read')
    : kind === 'support_ticket' ? actor.permissions.includes('dashboard.read') : true;
}

export function transitionQuality(current: QualityRecord, command: QualityCommand, actor: AuthUser, now = new Date()):
  { record: QualityRecord; status: 'in_progress' | 'done'; dueDate?: Date } {
  if (!command || command.action === 'start' || current.phase === 'closed') {
    throw new ConflictException('This corrective action cannot be changed');
  }
  if (command.revision !== current.revision) throw new ConflictException('Corrective action changed; reload it');
  const revision = current.revision + 1;
  const external = current.sourceKind === 'audit' || current.sourceKind === 'software_defect';
  const review = command.action === 'verify' || command.action === 'not_required';
  if (review && external && command.sourceReviewed !== true) throw new BadRequestException('Confirm review of the original external record');
  const evidence = review && external ? { externalSourceReviewed: true } : {};
  if (command.action === 'not_required' && current.phase === 'assessment') {
    return { record: { ...current, ...evidence, revision, phase: 'closed', rationale: field(command.rationale, 'rationale') }, status: 'done' };
  }
  if (command.action === 'plan' && (current.phase === 'assessment' || current.phase === 'rework')) {
    const plan = { cause: field(command.cause, 'cause'), similarCases: field(command.similarCases, 'similarCases'),
      measure: field(command.measure, 'measure'), criterion: field(command.criterion, 'criterion') };
    return { record: { ...current, revision, phase: 'planned', plan }, status: 'in_progress', dueDate: futureDate(command.dueDate, now) };
  }
  if (command.action !== 'verify' || current.phase !== 'planned' || !current.plan) throw new ConflictException('Record the action and its success criterion before verification');
  const outcome = command.outcome;
  if (!['effective', 'ineffective', 'insufficient'].includes(outcome)) throw new BadRequestException('Unknown verification outcome');
  const verification = { outcome, observation: field(command.observation, 'observation'), at: now.toISOString(), actorId: actor.id, actorName: actor.displayName };
  if (outcome === 'effective') return { record: { ...current, ...evidence, revision, phase: 'closed', review: verification }, status: 'done' };
  return { record: { ...current, ...evidence, revision, phase: outcome === 'ineffective' ? 'rework' : 'planned', review: verification },
    status: 'in_progress', dueDate: futureDate(command.nextDueDate, now) };
}
