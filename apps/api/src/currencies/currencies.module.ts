import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PermissionsGuard } from '../auth/permissions.guard';
import { UsersModule } from '../users/users.module';
import { CurrenciesController } from './currencies.controller';
import { CurrenciesService } from './currencies.service';

@Module({
  imports: [AuthModule, UsersModule],
  controllers: [CurrenciesController],
  providers: [CurrenciesService, PermissionsGuard],
  exports: [CurrenciesService],
})
export class CurrenciesModule {}
