import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PermissionsGuard } from '../auth/permissions.guard';
import { UsersModule } from '../users/users.module';
import { ReferencesController } from './references.controller';
import { ReferencesService } from './references.service';

@Module({
  imports: [AuthModule, UsersModule],
  controllers: [ReferencesController],
  providers: [ReferencesService, PermissionsGuard],
  exports: [ReferencesService],
})
export class ReferencesModule {}
