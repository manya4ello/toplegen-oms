import { renderToStaticMarkup } from 'react-dom/server';
import { RfqParticipantCorrection } from './rfq-participant-correction';

let locale: 'en' | 'ru' | 'he';
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale }) }));
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));

describe('RFQ party binding state', () => {
  it.each([
    ['en', 'Unlinked'],
    ['ru', 'Не привязан'],
    ['he', 'ללא שיוך'],
  ] as const)('shows literal names separately from CRM links in %s', (language, unlinked) => {
    locale = language;
    const html = renderToStaticMarkup(<RfqParticipantCorrection
      rfqId="fixture-rfq"
      actorScope="fixture-employee"
      requester={{ id: null, name: 'Fixture requester as received' }}
      endCustomer={{ id: 'end-fixture', name: 'Fixture verified company' }}
      version={0}
      canEdit={false}
      canReadCompanies
    />);
    expect(html).toContain('Fixture requester as received');
    expect(html).toContain(unlinked);
    expect(html).toContain('href="/app/companies/end-fixture"');
    expect(html.match(/href=/g)).toHaveLength(1);
    expect(html).not.toContain('<button');
  });
});
