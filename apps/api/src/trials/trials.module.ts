import { forwardRef, Module } from '@nestjs/common';
import { AlertsModule } from '../alerts/alerts.module';
import { AuthModule } from '../auth/auth.module';
import { InventoryModule } from '../inventory/inventory.module';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { UsersModule } from '../users/users.module';
import { TrialsController } from './trials.controller';
import { TrialsService } from './trials.service';

@Module({
  imports: [
    AuthModule,
    UsersModule,
    AlertsModule,
    InventoryModule,
    forwardRef(() => SalesOrdersModule),
  ],
  controllers: [TrialsController],
  providers: [TrialsService],
  exports: [TrialsService],
})
export class TrialsModule {}
