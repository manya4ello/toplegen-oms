import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { EmailConnectorAccessService } from './email-connector-access.service';

@Module({
  imports: [DatabaseModule],
  providers: [EmailConnectorAccessService],
  exports: [EmailConnectorAccessService],
})
export class EmailConnectorAccessModule {}
