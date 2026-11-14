import { Module } from '@nestjs/common';
import { AttachmentsModule } from '../attachments/attachments.module';
import { ExternalIntakeService } from './external-intake.service';

/** Import in explicit kind modules. There is intentionally no public controller. */
@Module({
  imports: [AttachmentsModule],
  providers: [ExternalIntakeService],
  exports: [ExternalIntakeService],
})
export class ExternalIntakeModule {}
