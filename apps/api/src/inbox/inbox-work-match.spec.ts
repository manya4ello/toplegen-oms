import {
  compareMail,
  recheckSince,
  type MailEvidence,
  type WorkRecord,
} from './inbox-work-match';
const mail: MailEvidence = {
  subject: 'Fwd: PO-42',
  body: 'SKU ZX-11 qty 3 pcs 5 USD due 2026-11-26',
  attachmentNames: [],
  hashes: [],
  unreadAttachments: false,
  extracted: [],
};
const order: WorkRecord = {
  type: 'sales_order',
  id: 'one',
  number: 'SO-99',
  refs: ['PO-42'],
  lines: [
    {
      sku: 'ZX-11',
      qty: '3.00',
      unit: 'pcs',
      price: '5.00',
      currency: 'USD',
      due: '2026-11-26',
    },
  ],
};
describe('material coverage of inbound work', () => {
  it('recognizes every stated term without a provider and resists a second possible order', () => {
    expect(compareMail(mail, [order]).state).toBe('handled');
    expect(compareMail(mail, [order, { ...order, id: 'two' }]).state).toBe(
      'new',
    );
    expect(
      compareMail({ ...mail, subject: 'Re: another question about PO-42' }, [
        order,
      ]).state,
    ).toBe('differences');
  });
  it.each([
    ['qty 3', 'qty 4', 'quantity'],
    ['5 USD', '5 ILS', 'price'],
    ['11-26', '12-01', 'due'],
    ['ZX-11', 'ZZ-12', 'item'],
  ])('detects a changed term %s', (before, after, reason) => {
    expect(
      compareMail({ ...mail, body: mail.body.replace(before, after) }, [
        order,
      ]).reasons.join(' '),
    ).toContain(reason);
  });
  it('requires complete coverage of attachments and all unstructured instructions', () => {
    expect(
      compareMail({ ...mail, attachmentNames: ['new.pdf'] }, [order]).state,
    ).toBe('differences');
    expect(
      compareMail(
        { ...mail, body: mail.body + '\nPlease change the recipient.' },
        [order],
      ).state,
    ).toBe('differences');
    expect(
      compareMail(
        { ...mail, body: '', attachmentNames: ['PO-42.pdf'], hashes: ['same'] },
        [{ ...order, hashes: ['same'] }],
      ).state,
    ).toBe('handled');
    expect(compareMail({ ...mail, body: '' }, [order]).state).toBe(
      'differences',
    );
  });
  it('includes three working days across the Israeli weekend', () =>
    expect(recheckSince(new Date('2026-11-22T12:00Z'), 3).toISOString()).toBe(
      '2026-11-17T12:00:00.000Z',
    ));
});
