import type { AuthUser } from '../../auth/auth.types';
import { ToolCallValidatorService } from './tool-call-validator.service';

const user: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: '22222222-2222-4222-8222-222222222222',
  login: 'operator@example.test',
  displayName: 'Operator',
  roles: ['sales_manager'],
  permissions: ['ai.use', 'companies.read', 'quotation.manage'],
};

describe('ToolCallValidatorService', () => {
  const service = new ToolCallValidatorService();

  it('allows a declared tool only when both permission and active-skill envelope allow it', () => {
    expect(service.validate('lookupCompany', { partialName: 'Acme' }, user, {
      allowedTools: new Set(['lookupCompany']),
    })).toMatchObject({ allowed: true, riskLevel: 'read' });
  });

  it('blocks a valid tool injected from another skill even when the principal has its permission', () => {
    expect(service.validate('buildQuotationDraft', { rfqId: 'RFQ-1' }, user, {
      allowedTools: new Set(['lookupCompany']),
    })).toMatchObject({
      allowed: false,
      blockedReason: 'Tool is not allowed for the active skill: buildQuotationDraft',
    });
  });

  it('blocks a tool when the effective principal lacks its permission', () => {
    expect(service.validate('getShipmentDetail', { shipmentId: 'SH-1' }, user, {
      allowedTools: new Set(['getShipmentDetail']),
    })).toMatchObject({ allowed: false, blockedReason: 'Missing permission: shipment.read' });
  });

  it('keeps receivables reads inside both the role permission and skill envelope', () => {
    const financeUser = {
      ...user,
      permissions: [...user.permissions, 'balances.read'],
    } as AuthUser;
    expect(service.validate('getReceivables', {}, financeUser, {
      allowedTools: new Set(['getReceivables']),
    })).toMatchObject({ allowed: true, riskLevel: 'read' });
    expect(service.validate('getReceivables', {}, user, {
      allowedTools: new Set(['getReceivables']),
    })).toMatchObject({
      allowed: false,
      blockedReason: 'Missing permission: balances.read',
    });
  });

  it('fails closed for an unknown tool requested by hostile model output', () => {
    expect(service.validate('executeArbitrarySql', { sql: 'drop table' }, user)).toMatchObject({
      allowed: false,
      blockedReason: 'Unknown tool: executeArbitrarySql',
    });
  });
});
