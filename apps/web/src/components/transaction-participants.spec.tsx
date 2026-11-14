import { renderToStaticMarkup } from 'react-dom/server';
import { ParticipantsSummary } from './transaction-participants';
import { participantRoles, type TransactionParticipants } from '@/lib/transaction-participants';
let mockLocale = 'ru';
jest.mock('./providers', () => ({ useLocale: () => ({ locale: mockLocale }) }));
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
describe('FEAT-131 role summary', () => {
  it.each(['ru', 'en', 'he'])('keeps all six explicit names isolated in %s', locale => {
    mockLocale = locale;
    const value = { schemaVersion: 1, scheme: 'customer_quote_dealer_order', ...Object.fromEntries(participantRoles.map(role => [role, { companyId: role, name: `Synthetic ${role}` }])) } as TransactionParticipants;
    const html = renderToStaticMarkup(<ParticipantsSummary value={value} />);
    for (const role of participantRoles) expect(html).toContain(`<bdi>Synthetic ${role}</bdi>`);
    expect(html).not.toContain('companyId');
  });
  it('does not invent legacy roles from a company name', () => {
    mockLocale = 'ru';
    const html = renderToStaticMarkup(<ParticipantsSummary value={null} />);
    expect(html).toContain('Роли не указаны'); expect(html).not.toContain('<bdi>');
  });
});
