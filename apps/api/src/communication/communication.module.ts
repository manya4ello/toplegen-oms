import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OutboundEmailModule } from '../email/outbound-email.module';
import { UsersModule } from '../users/users.module';
import { CommunicationController } from './communication.controller';
import { CommunicationPolicyService } from './communication-policy.service';
import { CommunicationService } from './communication.service';
import { CommunicationTransportGateway } from './communication-transport.gateway';

@Module({
  imports: [AuthModule, OutboundEmailModule, UsersModule],
  controllers: [CommunicationController],
  providers: [
    CommunicationPolicyService,
    CommunicationTransportGateway,
    CommunicationService,
  ],
  exports: [CommunicationPolicyService, CommunicationService],
})
export class CommunicationModule {}
