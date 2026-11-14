import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CompaniesModule } from '../companies/companies.module';
import { CommonModule } from '../common/common.module';
import { DatabaseModule } from '../database/database.module';
import { ProductsModule } from '../products/products.module';
import { RfqsModule } from '../rfqs/rfqs.module';
import { UsersModule } from '../users/users.module';
import { AiAdminController } from './ai-admin.controller';
import { ApiActionsController } from './api-actions.controller';
import { ApiEntityResolverController } from './api-entity-resolver.controller';
import { ApiActionService } from './api-action.service';
import { AiController } from './ai.controller';
import { AiClientFactory } from './ai-client.factory';
import { AiEndpointPolicyService } from './ai-endpoint-policy.service';
import { AiProviderRegistryService } from './ai-provider-registry.service';
import { AiEmployeeService } from './agent/ai-employee.service';
import { ActionRegistryService } from './action-registry.service';
import { AiSuggestService } from './ai-suggest.service';
import { EntityResolverService } from './entity-resolver.service';

@Module({
  imports: [
    AuthModule,
    CommonModule,
    DatabaseModule,
    CompaniesModule,
    ProductsModule,
    RfqsModule,
    UsersModule,
  ],
  controllers: [AiController, AiAdminController, ApiActionsController, ApiEntityResolverController],
  providers: [
    AiEndpointPolicyService,
    AiProviderRegistryService,
    AiClientFactory,
    AiEmployeeService,
    ActionRegistryService,
    AiSuggestService,
    EntityResolverService,
    ApiActionService,
  ],
  exports: [AiClientFactory, AiProviderRegistryService, AiEmployeeService, ActionRegistryService],
})
export class AiModule {}
