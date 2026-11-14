import { Test, type TestingModule } from '@nestjs/testing';
import { CommonModule } from '../common/common.module';
import { MailServerNetworkPolicyService } from './mail-server-network-policy.service';
import { OutboundEmailGatewayService } from './outbound-email-gateway.service';
import { OutboundEmailModule } from './outbound-email.module';

describe('OutboundEmailModule production wiring', () => {
  let module: TestingModule;

  afterEach(async () => {
    await module?.close();
  });

  it('injects the protected SMTP network policy into the outbound gateway', async () => {
    module = await Test.createTestingModule({
      imports: [CommonModule, OutboundEmailModule],
    }).compile();

    const policy = module.get(MailServerNetworkPolicyService);
    const gateway = module.get(OutboundEmailGatewayService) as unknown as {
      mailNetworkPolicy?: MailServerNetworkPolicyService;
    };

    expect(policy).toBeInstanceOf(MailServerNetworkPolicyService);
    expect(gateway.mailNetworkPolicy).toBe(policy);
  });
});
