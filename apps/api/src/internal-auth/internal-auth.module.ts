import { Module, forwardRef } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { HelpModule } from '../help/help.module';
import { InternalAuthController } from './internal-auth.controller';
import { InternalAuthService } from './internal-auth.service';
import { InternalAuthGuard } from './internal-auth.guard';

@Module({
  imports: [DatabaseModule, forwardRef(() => AuthModule), forwardRef(() => HelpModule)],
  controllers: [InternalAuthController],
  providers: [InternalAuthService, InternalAuthGuard],
  exports: [InternalAuthService, InternalAuthGuard],
})
export class InternalAuthModule {}
