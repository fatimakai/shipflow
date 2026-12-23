import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import type { EnvironmentVariables } from '../config/env.validation';
import { NotesModule } from '../notes/notes.module';
import { AiActivitySummaryService } from './ai-activity-summary.service';
import { AiCoreModule } from './ai-core.module';
import { AiChatService } from './ai-chat.service';
import { AI_PROVIDER } from './ai.constants';
import { AiController } from './ai.controller';
import { createAiProvider } from './ai.providers';

@Module({
  imports: [AiCoreModule, AuthModule, AuthorizationModule, NotesModule],
  controllers: [AiController],
  providers: [
    {
      provide: AI_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) =>
        createAiProvider(config),
    },
    AiChatService,
    AiActivitySummaryService,
  ],
})
export class AiModule {}
