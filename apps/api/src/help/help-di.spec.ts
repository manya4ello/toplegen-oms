import { Test } from '@nestjs/testing';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AI_PROVIDER } from './ai-provider.interface';
import { HelpService } from './help.service';

describe('HelpService dependency injection', () => {
  it('receives the live Prisma token even though the fallback type is nullable', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        HelpService,
        { provide: AI_PROVIDER, useValue: null },
        { provide: PrismaService, useValue: { connectionEnabled: true } },
        {
          provide: TenantContextService,
          useValue: { getTenantId: () => 'default' },
        },
      ],
    }).compile();

    expect(moduleRef.get(HelpService).getStatus()).toMatchObject({
      dbConnected: true,
    });
  });
});
