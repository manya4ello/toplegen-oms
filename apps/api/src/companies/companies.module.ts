import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PermissionsGuard } from '../auth/permissions.guard';
import { UsersModule } from '../users/users.module';
import { CompaniesController } from './companies.controller';
import { CompaniesService } from './companies.service';

@Module({
  imports: [AuthModule, UsersModule],
  controllers: [CompaniesController],
  providers: [CompaniesService, PermissionsGuard],
  exports: [CompaniesService],
})
export class CompaniesModule {}
