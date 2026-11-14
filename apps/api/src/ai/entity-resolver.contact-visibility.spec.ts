import { NotFoundException } from '@nestjs/common';
import { EntityResolverService } from './entity-resolver.service';
import { ApiEntityResolverController } from './api-entity-resolver.controller';
import type { AuthUser } from '../auth/auth.types';

const manager = {
  id: 'manager-1', tenantId: 'tenant-1', login: 'm', displayName: 'M',
  roles: ['sales_manager'], permissions: ['companies.read'],
} as AuthUser;

describe('contact resolution follows company visibility (#40)', () => {
  it('passes the caller to the contact read so an unassigned company stays hidden', async () => {
    const listContacts = jest.fn(async (_companyId: string, actor?: AuthUser) => {
      if (actor) throw new NotFoundException('Company not found');
      return [{ id: 'c-1', fullName: 'Jane Smith', email: 'jane@example.com' }];
    });
    const resolver = new EntityResolverService({} as never, { listContacts } as never, {} as never);
    const controller = new ApiEntityResolverController(resolver);

    const result = await controller.resolveContact({ companyId: 'foreign-co', name: 'Jane Smith' }, manager);

    expect(listContacts).toHaveBeenCalledWith('foreign-co', manager);
    expect(result).toMatchObject({ status: 'not_found' });
    expect(JSON.stringify(result)).not.toContain('jane@example.com');
  });
});
