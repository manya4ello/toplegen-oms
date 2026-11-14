import type { IAiProvider } from './ai-provider.interface';
import { HelpService } from './help.service';
import type { PrismaService } from '../database/prisma.service';

function createService(summary: string) {
  const aiProvider = {
    chat: jest.fn().mockResolvedValue({ content: summary }),
  } as unknown as IAiProvider;
  const prisma = {
    connectionEnabled: true,
    salesRfq: {
      findFirst: jest.fn().mockResolvedValue({
        rfqNo: 'RFQ-2026-0001',
        status: 'quoted',
        requesterCompanyName: 'Karat',
        responsibleUserName: 'Oleg Marlow',
        receivedAt: new Date('2026-08-02T00:00:00.000Z'),
        targetResponseAt: null,
        nextAction: 'Follow customer response',
      }),
    },
  } as unknown as PrismaService;
  return { service: new HelpService(aiProvider, prisma, null), aiProvider };
}

describe('HelpService entity summary language guard', () => {
  it('suppresses an unexpected CJK translation when the source contains no CJK text', async () => {
    const { service } = createService('Запрос находится на стадии 报价.');

    await expect(
      service.summarizeEntity(
        { entityType: 'rfq', entityId: 'rfq-1' },
        'ru',
        'tenant-1',
        ['rfq.read'],
      ),
    ).resolves.toEqual({ summary: '' });
  });

  it('returns a summary written in the requested language', async () => {
    const { service } = createService(
      'Запрос находится на стадии подготовки предложения.',
    );

    await expect(
      service.summarizeEntity(
        { entityType: 'rfq', entityId: 'rfq-1' },
        'ru',
        'tenant-1',
        ['rfq.read'],
      ),
    ).resolves.toEqual({
      summary: 'Запрос находится на стадии подготовки предложения.',
    });
  });
});
