import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PermissionsGuard } from '../auth/permissions.guard';
import { UsersModule } from '../users/users.module';
import { VatController } from './vat.controller';
import { VatService } from './vat.service';

@Module({
  imports: [AuthModule, UsersModule],
  controllers: [VatController],
  providers: [VatService, PermissionsGuard],
  exports: [VatService],
})
export class VatModule {}
