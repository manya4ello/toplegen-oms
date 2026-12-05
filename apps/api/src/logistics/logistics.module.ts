import { ExternalInboundController } from './external-inbound.controller';
import { ExternalInboundService } from './external-inbound.service';
import { ExternalIntakeModule } from '../external-intake/external-intake.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CompaniesModule } from '../companies/companies.module';
import { InventoryModule } from '../inventory/inventory.module';
import { ProcurementModule } from '../procurement/procurement.module';
import { ProductsModule } from '../products/products.module';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { UsersModule } from '../users/users.module';
import { AlertsModule } from '../alerts/alerts.module';
import { MessengerModule } from '../messenger/messenger.module';
import { TasksModule } from '../tasks/tasks.module';
import { OutboundEmailModule } from '../email/outbound-email.module';
import { LogisticsController } from './logistics.controller';
import { DeliveryCommitmentsController, DeliveryPerformanceController, ShipmentQualityController } from './delivery-quality.controller';
import { DeliveryQualityService } from './delivery-quality.service';
import { LogisticsService } from './logistics.service';
import { LogisticsMovementService } from './logistics-movement.service';
import { ShipmentWorkspaceBuilder } from './shipment-workspace-builder.service';

@Module({
  imports: [
    AuthModule,
    ExternalIntakeModule,
    forwardRef(() => AttachmentsModule),
    CompaniesModule,
    forwardRef(() => InventoryModule),
    forwardRef(() => ProcurementModule),
    ProductsModule,
    forwardRef(() => SalesOrdersModule),
    UsersModule,
    forwardRef(() => AlertsModule),
    forwardRef(() => MessengerModule),
    TasksModule,
    OutboundEmailModule,
  ],
  controllers: [ExternalInboundController, LogisticsController, DeliveryCommitmentsController, ShipmentQualityController, DeliveryPerformanceController],
  providers: [ExternalInboundService, LogisticsService, LogisticsMovementService, ShipmentWorkspaceBuilder, DeliveryQualityService],
  exports: [ExternalInboundService, LogisticsService, LogisticsMovementService],
})
export class LogisticsModule {}
