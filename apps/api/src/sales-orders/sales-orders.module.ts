import { Module, forwardRef } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AlertsModule } from '../alerts/alerts.module';
import { HandoffsModule } from '../handoffs/handoffs.module';
import { LandedCostModule } from '../landed-cost/landed-cost.module';
import { QuotationsModule } from '../quotations/quotations.module';
import { UsersModule } from '../users/users.module';
import { PortalModule } from '../portal/portal.module';
import { CompaniesModule } from '../companies/companies.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { ExternalIntakeModule } from '../external-intake/external-intake.module';
import { SalesOrdersController } from './sales-orders.controller';
import { SalesOrdersService } from './sales-orders.service';
import { CustomerPoImportController } from './customer-po-import.controller';
import { CustomerPoImportService } from './customer-po-import.service';

@Module({
  imports: [AuthModule, UsersModule, CompaniesModule, AttachmentsModule, ExternalIntakeModule, forwardRef(() => AlertsModule), HandoffsModule, LandedCostModule, forwardRef(() => QuotationsModule), forwardRef(() => PortalModule)],
  controllers: [SalesOrdersController, CustomerPoImportController],
  providers: [SalesOrdersService, CustomerPoImportService],
  exports: [SalesOrdersService],
})
export class SalesOrdersModule {}
