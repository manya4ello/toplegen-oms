import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { InternalAuthModule } from '../internal-auth/internal-auth.module';
import { PermissionsGuard } from '../auth/permissions.guard';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';
import { RolesController } from './roles.controller';
import { UsersController } from './users.controller';

@Module({
  imports: [forwardRef(() => AuthModule), InternalAuthModule],
  controllers: [UsersController, AuditController, RolesController],
  providers: [PermissionsGuard, AuditService],
  exports: [AuditService],
})
export class UsersModule {}
