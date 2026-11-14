import type { AuthUser } from '../auth/auth.types';
import { CompaniesService } from './companies.service';
import {
  companyVisibilityWhere,
  isCompanyVisibleTo,
} from './company-visibility';

describe('canonical company visibility characterized parity', () => {
  it.each([
    [[], true],
    [['custom_reader'], true],
    [['sales_manager'], false],
    [['technologist'], false],
    [['sales_manager', 'technologist'], false],
    [['sales_manager', 'system_admin'], true],
    [['technologist', 'director'], true],
    [['sales_manager', 'commercial_director'], true],
  ] as Array<[string[], boolean]>)(
    'roles %j preserve other-manager visibility %s',
    (roles, visible) => {
      const actor = { id: 'reader', roles } as AuthUser;
      expect(
        CompaniesService.isVisibleTo({ managerUserId: 'other' }, actor),
      ).toBe(visible);
      expect(
        CompaniesService.isVisibleTo({ managerUserId: 'reader' }, actor),
      ).toBe(true);
      expect(isCompanyVisibleTo({ managerUserId: null }, actor)).toBe(visible);
      expect(companyVisibilityWhere(actor)).toEqual(
        visible ? {} : { managerUserId: 'reader' },
      );
    },
  );
  it('preserves visibility without an actor', () => {
    expect(CompaniesService.isVisibleTo({ managerUserId: null })).toBe(true);
  });
});
