import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CompaniesModule } from '../companies/companies.module';
import { LogisticsModule } from '../logistics/logistics.module';
import { ProductsModule } from '../products/products.module';
import { QuotationsModule } from '../quotations/quotations.module';
import { ProcurementModule } from '../procurement/procurement.module';
import { RfqsModule } from '../rfqs/rfqs.module';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({
  imports: [
    AuthModule,
    CompaniesModule,
    ProductsModule,
    RfqsModule,
    QuotationsModule,
    SalesOrdersModule,
    LogisticsModule,
    ProcurementModule,
  ],
  controllers: [SearchController],
  providers: [SearchService],
})
export class SearchModule {}
