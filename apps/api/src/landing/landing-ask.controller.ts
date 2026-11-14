import {
  BadRequestException,
  Body,
  Controller,
  Ip,
  Logger,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { LandingAskService, type LandingLanguage } from './landing-ask.service';
import { SkipTenantGuard } from '../common/tenant.guard';
import { CaptchaGuard } from '../security/captcha.guard';

@Controller('landing')
@SkipTenantGuard()
export class LandingAskController {
  private readonly logger = new Logger(LandingAskController.name);

  constructor(private readonly landingAskService: LandingAskService) {}

  // 10 requests per 15 minutes per IP + Turnstile (FEAT-089). The landing
  // chat hits OPENAI_API_KEY costs per request, so abuse here is also a
  // direct money tap — CAPTCHA is non-negotiable when the secret is set.
  @Post('ask')
  @Throttle({ default: { limit: 10, ttl: 900000 } })
  @UseGuards(CaptchaGuard)
  async ask(
    @Body() body: { question?: unknown; lang?: unknown },
    @Ip() ip: string,
  ): Promise<{ answer: string }> {
    const { question, lang = 'en' } = body;

    if (typeof question !== 'string' || question.trim().length === 0) {
      throw new BadRequestException('question must be a non-empty string');
    }

    if (question.length > 300) {
      throw new BadRequestException('question must not exceed 300 characters');
    }

    if (lang !== 'en' && lang !== 'ru' && lang !== 'he') {
      throw new BadRequestException('lang must be en, ru, or he');
    }

    this.logger.debug(
      `Landing ask from ${ip}: "${question.slice(0, 60)}${question.length > 60 ? '...' : ''}"`,
    );

    return this.landingAskService.ask(question.trim(), lang as LandingLanguage);
  }
}
