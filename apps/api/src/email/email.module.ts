import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';
import { InboxModule } from '../inbox/inbox.module';
import { EmailController } from './email.controller';
import { SmtpImapController } from './smtp-imap.controller';
import { EmailConnectionService } from './email-connection.service';
import {
  EMAIL_CREDENTIAL_KEYRING_PROVIDER,
  EmailCredentialVaultService,
  loadEmailCredentialKeyringFromEnv,
} from './email-credential-vault.service';
import { EMAIL_CONNECTOR_ADAPTERS } from './email-connector-provider.interface';
import { EmailInboundSyncSinkService } from './email-inbound-sync-sink.service';
import { EmailSyncCoordinatorService } from './email-sync-coordinator.service';
import { EmailSyncSchedulerService } from './email-sync-scheduler.service';
import { EmailLegacyCutoverService } from './email-legacy-cutover.service';
import { EmailInstallationSecurityService } from './email-installation-security.service';
import {
  DefaultEmailProviderRevocationClient,
  EMAIL_PROVIDER_REVOCATION_CLIENT,
  EmailProviderRevocationService,
} from './email-provider-revocation.service';
import { EmailConnectorAccessModule } from './email-connector-access.module';
import { EmailOAuthConfigService } from './oauth/email-oauth-config.service';
import { EmailOAuthService } from './oauth/email-oauth.service';
import { EMAIL_OAUTH_PROVIDER_CLIENTS } from './oauth/email-oauth.types';
import { GoogleEmailOAuthProviderClient } from './oauth/google-email-oauth-provider.client';
import { MicrosoftEmailOAuthProviderClient } from './oauth/microsoft-email-oauth-provider.client';
import { GmailConnectorAdapter } from './gmail-connector.adapter';
import { MicrosoftGraphConnectorAdapter } from './microsoft-graph-connector.adapter';
import { MailServerNetworkPolicyService } from './mail-server-network-policy.service';
import {
  NodeImapMailboxPuller,
  SMTP_IMAP_MAILBOX_PULLER,
  SmtpImapConnectorAdapter,
} from './smtp-imap-connector.adapter';
import {
  DefaultMailServerConnectionProber,
  MAIL_SERVER_CONNECTION_PROBER,
  ProtectedSmtpImapService,
} from './protected-smtp-imap.service';

@Module({
  imports: [AuthModule, UsersModule, InboxModule, EmailConnectorAccessModule],
  controllers: [EmailController, SmtpImapController],
  providers: [
    EmailConnectionService,
    EmailCredentialVaultService,
    EmailInboundSyncSinkService,
    EmailSyncCoordinatorService,
    EmailSyncSchedulerService,
    EmailLegacyCutoverService,
    EmailInstallationSecurityService,
    DefaultEmailProviderRevocationClient,
    EmailProviderRevocationService,
    EmailOAuthConfigService,
    EmailOAuthService,
    GoogleEmailOAuthProviderClient,
    MicrosoftEmailOAuthProviderClient,
    GmailConnectorAdapter,
    MicrosoftGraphConnectorAdapter,
    MailServerNetworkPolicyService,
    NodeImapMailboxPuller,
    SmtpImapConnectorAdapter,
    DefaultMailServerConnectionProber,
    ProtectedSmtpImapService,
    {
      provide: SMTP_IMAP_MAILBOX_PULLER,
      useExisting: NodeImapMailboxPuller,
    },
    {
      provide: MAIL_SERVER_CONNECTION_PROBER,
      useExisting: DefaultMailServerConnectionProber,
    },
    {
      provide: EMAIL_CONNECTOR_ADAPTERS,
      useFactory: (
        google: GmailConnectorAdapter,
        microsoft: MicrosoftGraphConnectorAdapter,
        smtpImap: SmtpImapConnectorAdapter,
      ) => [google, microsoft, smtpImap],
      inject: [
        GmailConnectorAdapter,
        MicrosoftGraphConnectorAdapter,
        SmtpImapConnectorAdapter,
      ],
    },
    {
      provide: EMAIL_OAUTH_PROVIDER_CLIENTS,
      useFactory: (
        google: GoogleEmailOAuthProviderClient,
        microsoft: MicrosoftEmailOAuthProviderClient,
      ) => [google, microsoft],
      inject: [
        GoogleEmailOAuthProviderClient,
        MicrosoftEmailOAuthProviderClient,
      ],
    },
    {
      provide: EMAIL_PROVIDER_REVOCATION_CLIENT,
      useExisting: DefaultEmailProviderRevocationClient,
    },
    {
      provide: EMAIL_CREDENTIAL_KEYRING_PROVIDER,
      useValue: { getKeyring: loadEmailCredentialKeyringFromEnv },
    },
  ],
  exports: [
    EmailConnectionService,
    EmailCredentialVaultService,
    EmailSyncCoordinatorService,
    EmailLegacyCutoverService,
    EmailProviderRevocationService,
    EmailOAuthService,
    ProtectedSmtpImapService,
  ],
})
export class EmailModule {}
