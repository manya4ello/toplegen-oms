import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { RfqsModule } from '../rfqs/rfqs.module';
import { LogisticsModule } from '../logistics/logistics.module';
import { ProcurementModule } from '../procurement/procurement.module';
import { AuthModule } from '../auth/auth.module';
import { TestUtilsController } from './test-utils.controller';
import { TestUtilsService } from './test-utils.service';

@Module({
  imports: [DatabaseModule, RfqsModule, LogisticsModule, ProcurementModule, AuthModule],
  controllers: [TestUtilsController],
  providers: [TestUtilsService],
})
export class TestUtilsModule {}
