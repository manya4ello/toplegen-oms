import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { RetentionPolicyController } from './retention-policy.controller';
import { RetentionPolicyService } from './retention-policy.service';
import { retentionDeadline, RETENTION_CATEGORIES, RETENTION_POLICY_VERSION } from './retention-category-policy';

describe('approved retention policy foundation', () => {
  const service = new RetentionPolicyService({} as never, {} as never);

  it('clamps calendar months without rolling leap day into March', () => {
    expect(retentionDeadline(new Date('2024-02-29T12:34:56.789Z'), { unit: 'calendar_months', value: 24 })?.toISOString()).toBe('2026-02-28T12:34:56.789Z');
    expect(retentionDeadline(new Date('2025-01-31T12:00:00Z'), { unit: 'calendar_months', value: 1 })?.toISOString()).toBe('2025-02-28T12:00:00.000Z');
    expect(retentionDeadline(new Date('2023-02-28T12:00:00Z'), { unit: 'calendar_months', value: 12 })?.toISOString()).toBe('2024-02-28T12:00:00.000Z');
  });

  it('uses elapsed hours for 24h, preserving unknown/non-temporal deadlines', () => {
    expect(retentionDeadline(new Date('2026-03-28T23:00:00Z'), { unit: 'hours', value: 24 })?.toISOString()).toBe('2026-03-29T23:00:00.000Z');
    expect(retentionDeadline(new Date('invalid'), { unit: 'days', value: 90 })).toBeNull();
    expect(retentionDeadline(new Date(), { unit: 'none' })).toBeNull();
    expect(retentionDeadline(new Date(), { unit: 'artifact_deadline' })).toBeNull();
  });

  it('keeps approved preservation and review separate from legacy examples', () => {
    expect(service.getCatalog().policyVersion).toBe('2026-10-22/v1');
    expect(RETENTION_CATEGORIES.find(c => c.id === 'protected_business_evidence')?.action).toBe('preserve');
    expect(RETENTION_CATEGORIES.find(c => c.id === 'disabled_users')?.action).toBe('operator_review');
    expect(RETENTION_CATEGORIES.find(c => c.id === 'security_events')?.period).toEqual({ unit: 'calendar_months', value: 24 });
    expect(service.getDefaultSchedule()).toHaveLength(7);
    expect(service.getDefaultSchedule().every(row => row.isActive && row.notes?.startsWith('Unapproved example:'))).toBe(true);
  });

  it('protects all controller routes with authentication and compliance.manage', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, RetentionPolicyController)).toEqual([AuthGuard, PermissionsGuard]);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, RetentionPolicyController)).toEqual(['compliance.manage']);
  });

  it('rejects missing tenant and old policy before touching persistence', async () => {
    await expect(service.getExecutionState({ id: 'actor', tenantId: '' } as never)).rejects.toThrow('Current tenant');
    await expect(service.preview({ id: 'actor', tenantId: 'tenant' } as never, 'old')).rejects.toThrow('version changed');
    await expect(service.activate({ id: 'actor', tenantId: 'tenant', principalType: 'ai' } as never, { policyVersion: RETENTION_POLICY_VERSION, ownerConfirmed: true, reportId: 'id' })).rejects.toThrow('Human owner');
  });
});
