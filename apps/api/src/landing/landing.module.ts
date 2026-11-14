import { Module } from '@nestjs/common';
import { LandingAskController } from './landing-ask.controller';
import { LandingAskService } from './landing-ask.service';

@Module({
  controllers: [LandingAskController],
  providers: [LandingAskService],
})
export class LandingModule {}
