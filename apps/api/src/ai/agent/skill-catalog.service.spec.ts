import type { AuthUser } from '../../auth/auth.types';
import { SkillCatalogService } from './skill-catalog.service';

describe('SkillCatalogService receivables role surface', () => {
  const service = new SkillCatalogService();

  it('exposes the read-only receivables digest only with balances permission', () => {
    const withoutBalances = service
      .getForUser(['ai.use'])
      .map((skill) => skill.id);
    const withBalances = service
      .getForUser(['ai.use', 'balances.read'])
      .map((skill) => skill.id);

    expect(withoutBalances).not.toContain('receivables_digest');
    expect(withBalances).toContain('receivables_digest');
    expect(
      service.getById(
        'receivables_digest',
        ['ai.use', 'balances.read'] as AuthUser['permissions'],
      ).requiredInputs,
    ).toEqual([]);
  });
});
