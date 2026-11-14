import { Global, Module } from '@nestjs/common';
import { CaptchaGuard } from './captcha.guard';
import { TurnstileService } from './turnstile.service';

/**
 * Shared security primitives (FEAT-089). Marked `@Global` so any module can
 * `@UseGuards(CaptchaGuard)` without re-importing the providers locally.
 */
@Global()
@Module({
  providers: [TurnstileService, CaptchaGuard],
  exports: [TurnstileService, CaptchaGuard],
})
export class SecurityModule {}
