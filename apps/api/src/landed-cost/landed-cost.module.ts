import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';
import { CurrenciesModule } from '../currencies/currencies.module';
import { LandedCostController } from './landed-cost.controller';
import { LandedCostService } from './landed-cost.service';

@Module({
  imports: [AuthModule, UsersModule, CurrenciesModule],
  controllers: [LandedCostController],
  providers: [LandedCostService],
  exports: [LandedCostService],
})
export class LandedCostModule {}
