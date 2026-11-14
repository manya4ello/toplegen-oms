import { Module, forwardRef } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { InboxModule } from './inbox.module';
import { InboxExtractionActionsService } from './inbox-extraction-actions.service';
import { ProductsModule } from '../products/products.module';
import { CompaniesModule } from '../companies/companies.module';
import { UsersModule } from '../users/users.module';
import { RfqsModule } from '../rfqs/rfqs.module';
import { QuotationsModule } from '../quotations/quotations.module';

import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { AuthModule } from '../auth/auth.module';
import { InboxExtractionActionsController } from './inbox-extraction-actions.controller';

@Module({
  imports: [AuthModule, DatabaseModule, InboxModule, ProductsModule, CompaniesModule, UsersModule, RfqsModule, QuotationsModule, forwardRef(() => SalesOrdersModule)],
  controllers: [InboxExtractionActionsController],
  providers: [InboxExtractionActionsService],
  exports: [InboxExtractionActionsService],
})
export class InboxExtractionActionsModule {}
