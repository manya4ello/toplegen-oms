import { Module } from '@nestjs/common';
import { EmailConnectorAccessModule } from './email-connector-access.module';
import {
  EMAIL_CREDENTIAL_KEYRING_PROVIDER,
  EmailCredentialVaultService,
  loadEmailCredentialKeyringFromEnv,
} from './email-credential-vault.service';
import { MailServerNetworkPolicyService } from './mail-server-network-policy.service';
import { OutboundEmailGatewayService } from './outbound-email-gateway.service';

@Module({
  imports: [EmailConnectorAccessModule],
  providers: [
    EmailCredentialVaultService,
    MailServerNetworkPolicyService,
    OutboundEmailGatewayService,
    {
      provide: EMAIL_CREDENTIAL_KEYRING_PROVIDER,
      useValue: { getKeyring: loadEmailCredentialKeyringFromEnv },
    },
  ],
  exports: [OutboundEmailGatewayService],
})
export class OutboundEmailModule {}
