import type { ExecutionContext } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import type { AuthUser } from '../auth/auth.types';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { SearchController } from './search.controller';
import type { SearchResultItem, SearchService } from './search.service';

describe('SearchController actor handoff', () => {
  const actor: AuthUser = {
    id: 'reader-1', tenantId: 'tenant-1', login: 'reader', displayName: 'Reader',
    roles: ['sales_manager'], permissions: ['dashboard.read', 'companies.read'],
  };

  it.each(['CTR-2026', undefined])('forwards the exact actor with query %s and preserves the envelope', async (query) => {
    const results: SearchResultItem[] = [{
      type: 'contract', id: 'contract-1', title: 'CTR-2026-0001',
      subtitle: 'Paper · Company', href: '/app/contracts/contract-1',
    }];
    const search = jest.fn().mockResolvedValue(results);
    const controller = new SearchController({ search } as unknown as SearchService);
    const response = await controller.search(query, actor);

    expect(response).toEqual({ results });
    expect(search).toHaveBeenCalledWith(query ?? '', actor);
    expect(search.mock.calls[0][1]).toBe(actor);
  });

  it('extracts the authenticated request user into the actor argument', () => {
    const metadata = Reflect.getMetadata(ROUTE_ARGS_METADATA, SearchController, 'search') as Record<string, {
      index: number;
      factory?: (data: unknown, context: ExecutionContext) => unknown;
    }>;
    const actorArgument = Object.values(metadata).find((argument) => argument.index === 1);
    expect(actorArgument?.factory).toEqual(expect.any(Function));
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ user: actor }) }),
    } as unknown as ExecutionContext;
    expect(actorArgument!.factory!(undefined, context)).toBe(actor);
  });

  it('requires dashboard.read, so a read-only companies role cannot search', () => {
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const handler = SearchController.prototype.search;
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual(['dashboard.read']);
  });
});
