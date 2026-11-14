import { Module } from '@nestjs/common';
import { AiModule } from '../ai.module';
import { AuthModule } from '../../auth/auth.module';
import { AlertsModule } from '../../alerts/alerts.module';
import { BalancesModule } from '../../balances/balances.module';
import { CompaniesModule } from '../../companies/companies.module';
import { DatabaseModule } from '../../database/database.module';
import { LogisticsModule } from '../../logistics/logistics.module';
import { PricingModule } from '../../pricing/pricing.module';
import { ProductsModule } from '../../products/products.module';
import { QuotationsModule } from '../../quotations/quotations.module';
import { RfqsModule } from '../../rfqs/rfqs.module';
import { TasksModule } from '../../tasks/tasks.module';
import { UsersModule } from '../../users/users.module';
import { WikiModule } from '../../wiki/wiki.module';
import { HelpModule } from '../../help/help.module';
import { AgentController } from './agent.controller';
import { AgentService } from './agent.service';
import { AgentAuditService } from './agent-audit.service';
import { OperationalSnapshotService } from './operational-snapshot.service';
import { SkillCatalogService } from './skill-catalog.service';
import { ToolCallValidatorService } from './tool-call-validator.service';

@Module({
  imports: [
    AiModule,
    AuthModule,
    AlertsModule,
    BalancesModule,
    CompaniesModule,
    DatabaseModule,
    LogisticsModule,
    PricingModule,
    ProductsModule,
    QuotationsModule,
    RfqsModule,
    TasksModule,
    UsersModule,
    WikiModule,
    HelpModule,
  ],
  controllers: [AgentController],
  providers: [
    AgentService,
    AgentAuditService,
    OperationalSnapshotService,
    SkillCatalogService,
    ToolCallValidatorService,
  ],
})
export class AgentModule {}
