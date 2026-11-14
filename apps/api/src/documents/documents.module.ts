import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { AttachmentsModule } from '../attachments/attachments.module';
import { DocumentArtifactService } from './document-artifact.service';
import { DocumentArtifactController } from './document-artifact.controller';

@Module({
  imports: [AuthModule, UsersModule, AttachmentsModule],
  controllers: [DocumentsController, DocumentArtifactController],
  providers: [DocumentsService, DocumentArtifactService],
  exports: [DocumentsService, DocumentArtifactService],
})
export class DocumentsModule {}
