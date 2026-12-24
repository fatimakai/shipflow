import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';
import { AiUsageService } from './ai-usage.service';
import { createEmbeddingProvider } from './embedding.providers';
import { EMBEDDING_PROVIDER } from './embedding.types';

/** What both the assistant and workspace notes need. */
@Module({
  providers: [
    AiUsageService,
    {
      provide: EMBEDDING_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) =>
        createEmbeddingProvider(config),
    },
  ],
  exports: [AiUsageService, EMBEDDING_PROVIDER],
})
export class AiCoreModule {}
