import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { PricingEngineService } from './pricing-engine.service';
import { PricingEngineController } from './pricing-engine.controller';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [PricingEngineController],
  providers: [PricingEngineService],
  exports: [PricingEngineService],
})
export class PricingEngineModule {}
