import { PiiResidualErasureController } from './pii-residual-erasure.controller';
import { PiiResidualErasureService } from './pii-residual-erasure.service';
import { MESSENGER_OPERATION_KIND, parseMessengerSelection } from './pii-residual-erasure.types';

describe('BUG-158 U11 exact messenger selection', () => {
  const target = { family: 'messenger_user_links', id: '10000000-0000-4000-8000-000000000001', subjectConfirmed: true, sourceDigest: 'a'.repeat(64), effect: 'identity-erasure', fields: [] };
  const selection = { kind: MESSENGER_OPERATION_KIND, idempotencyKey: 'messenger-test-key', targets: [target] };
  it('requires stable identity and explicit personal assertion without email guessing', () => {
    expect(parseMessengerSelection(selection)).toEqual(selection);
    for (const patch of [{ subjectConfirmed: false }, { id: undefined }, { email: 'guess@example.test' }, { sourceDigest: 'bad' }, { family: 'arbitrary_table' }]) {
      expect(() => parseMessengerSelection({ ...selection, targets: [{ ...target, ...patch }] })).toThrow();
    }
  });
  it('accepts only selected label spans on company channels', () => {
    const channel = { ...target, family: 'crm_company_channels', effect: 'field-redaction', fields: [{ field: 'label', sourceDigest: 'b'.repeat(64), spans: [{ start: 1, end: 3 }] }] };
    expect(parseMessengerSelection({ ...selection, targets: [channel] }).targets[0]).toEqual(channel);
    expect(() => parseMessengerSelection({ ...selection, targets: [{ ...channel, fields: [{ ...channel.fields[0], field: 'externalId' }] }] })).toThrow();
    expect(() => parseMessengerSelection({ ...selection, targets: [target, target] })).toThrow();
  });
});


describe('BUG-158 U11 residual endpoint facade routing', () => {
  it('routes review and preview independently to the versioned messenger adapter', async () => {
    const job = '20000000-0000-4000-8000-000000000002';
    const target = { family: 'messenger_user_links', id: '10000000-0000-4000-8000-000000000001', subjectConfirmed: true, sourceDigest: 'a'.repeat(64), effect: 'identity-erasure', fields: [] };
    const selection = { kind: MESSENGER_OPERATION_KIND, idempotencyKey: 'facade-routing-key', targets: [target] };
    const reviewInput = { kind: MESSENGER_OPERATION_KIND, family: target.family, id: target.id };
    const actor = { id: '30000000-0000-4000-8000-000000000003', tenantId: 'synthetic', permissions: ['compliance.manage'] };
    const adapter = {
      review: jest.fn().mockResolvedValue({ kind: MESSENGER_OPERATION_KIND, sourceDigest: target.sourceDigest }),
      preview: jest.fn().mockImplementation(async (_job: string, input: unknown) => ({ kind: MESSENGER_OPERATION_KIND, state: 'preview', selection: parseMessengerSelection(input) })),
    };
    const service = new PiiResidualErasureService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, undefined, undefined, adapter as never);
    const controller = new PiiResidualErasureController(service, {} as never);
    await expect(controller.review(job, reviewInput, actor as never)).resolves.toEqual({ kind: MESSENGER_OPERATION_KIND, sourceDigest: target.sourceDigest });
    expect(adapter.preview).not.toHaveBeenCalled();
    await expect(controller.preview(job, selection, actor as never)).resolves.toEqual({ kind: MESSENGER_OPERATION_KIND, state: 'preview', selection });
    expect(adapter.review).toHaveBeenCalledTimes(1);
    expect(adapter.review).toHaveBeenCalledWith(job, reviewInput, actor);
    expect(adapter.preview).toHaveBeenCalledTimes(1);
    expect(adapter.preview).toHaveBeenCalledWith(job, selection, actor);
  });
});
