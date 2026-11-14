import { ForbiddenException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { SmtpImapController } from './smtp-imap.controller';

const personalActor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: 'tenant-a',
  login: 'employee@example.test',
  displayName: 'Employee',
  roles: ['sales_manager'],
  permissions: ['email.connections.personal.manage'],
};

function harness() {
  const service = {
    testConnection: jest.fn().mockResolvedValue({ smtp: { ok: true } }),
  };
  return {
    subject: new SmtpImapController(
      service as never,
      { getTenantId: () => 'tenant-a' } as never,
    ),
    service,
  };
}

describe('SmtpImapController ownership permissions', () => {
  it('rejects an organization probe before network I/O for a personal-only employee', async () => {
    const { subject, service } = harness();
    await expect(
      subject.testConnection({ ownership: 'ORGANIZATION' } as never, personalActor),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.testConnection).not.toHaveBeenCalled();
  });

  it('allows a personal probe without settings.manage', async () => {
    const { subject, service } = harness();
    await subject.testConnection({ ownership: 'PERSONAL' } as never, personalActor);
    expect(service.testConnection).toHaveBeenCalledTimes(1);
  });
});
