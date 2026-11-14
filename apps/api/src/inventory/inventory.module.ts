import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LogisticsModule } from '../logistics/logistics.module';
import { ProcurementModule } from '../procurement/procurement.module';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { UsersModule } from '../users/users.module';
import { InventoryController } from './inventory.controller';
import { InventoryService } from './inventory.service';
import { InventoryWriteOptionsService } from './inventory-write-options.service';
import { ProductsModule } from '../products/products.module';
import { InventoryAgentActionsService } from './inventory-agent-actions.service';

@Module({
  imports: [
    AuthModule,
    forwardRef(() => LogisticsModule),
    forwardRef(() => ProcurementModule),
    forwardRef(() => SalesOrdersModule),
    UsersModule,
    ProductsModule,
  ],
  controllers: [InventoryController],
  providers: [InventoryService, InventoryWriteOptionsService, InventoryAgentActionsService],
  exports: [InventoryService, InventoryAgentActionsService],
})
export class InventoryModule {}
