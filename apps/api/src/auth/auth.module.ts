import { forwardRef, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ServicePrincipalResponseInterceptor } from './service-principal-response';
import { ApiContractController } from './api-contract.controller';
import { ApiTokensController } from './api-tokens.controller';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { ClaimCodeService } from './claim-code.service';
import { LoginAnomalyService } from './login-anomaly.service';
import { LoginLockoutService } from './login-lockout.service';
import { UsersModule } from '../users/users.module';
import { TenantsModule } from '../tenants/tenants.module';
import { EmailConnectionService } from '../email/email-connection.service';
import { USER_OFFBOARDING_PORT } from './user-offboarding.port';
import { EmailConnectorAccessModule } from '../email/email-connector-access.module';
import { McpOAuthController } from './mcp-oauth.controller';
import { McpOAuthService } from './mcp-oauth.service';
import { AuthIdentityService } from './auth-identity.service';
import { ServiceAccountsController } from './service-accounts.controller';
import { ServiceAccountsService } from './service-accounts.service';
import { ServiceAccountExpiryService } from './service-account-expiry.service';
import { AuthIdentityAdminController, AuthIdentityConfirmationController } from './auth-identity.controller';
import { UserCredentialsController } from './user-credentials.controller';
import { UserCredentialsService } from './user-credentials.service';

@Module({
  imports: [
    forwardRef(() => UsersModule),
    forwardRef(() => TenantsModule),
    EmailConnectorAccessModule,
  ],
  controllers: [AuthController, ApiTokensController, ApiContractController, McpOAuthController, AuthIdentityAdminController, AuthIdentityConfirmationController, ServiceAccountsController, UserCredentialsController],
  providers: [
    AuthService,
    AuthIdentityService,
    UserCredentialsService,
    ServiceAccountsService,
    ServiceAccountExpiryService,
    { provide: APP_INTERCEPTOR, useClass: ServicePrincipalResponseInterceptor },
    ClaimCodeService,
    LoginLockoutService,
    LoginAnomalyService,
    EmailConnectionService,
    McpOAuthService,
    {
      provide: USER_OFFBOARDING_PORT,
      useExisting: EmailConnectionService,
    },
  ],
  exports: [
    AuthService,
    ClaimCodeService,
    LoginLockoutService,
    LoginAnomalyService,
    McpOAuthService,
  ],
})
export class AuthModule {}
