import { Logger, Module, forwardRef } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { AI_PROVIDER } from './ai-provider.interface';
import { HelpController } from './help.controller';
import { HelpService } from './help.service';
import { OpenAiProvider } from './openai-provider';

@Module({
  imports: [forwardRef(() => AuthModule), DatabaseModule],
  controllers: [HelpController],
  exports: [HelpService],
  providers: [
    {
      provide: AI_PROVIDER,
      useFactory: () => {
        if (process.env.OPENAI_API_KEY) {
          return new OpenAiProvider();
        }
        new Logger('HelpModule').warn(
          'OPENAI_API_KEY not set — AI provider will be null, help will use fallback mode',
        );
        return null;
      },
    },
    HelpService,
  ],
})
export class HelpModule {}
