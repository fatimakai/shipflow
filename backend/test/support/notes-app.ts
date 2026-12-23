import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { App } from 'supertest/types';
import { EMBEDDING_PROVIDER } from '../../src/ai/embedding.types';
import { AppModule } from '../../src/app.module';
import { configureApplication } from '../../src/app.setup';
import { EnvironmentVariables } from '../../src/config/env.validation';
import type { FakeEmbedder } from './fake-embedder';

/** Starts the application with the fake embedder in place of a provider. */
export async function startNotesApp(
  embedder: FakeEmbedder,
  customize: (builder: TestingModuleBuilder) => TestingModuleBuilder = (
    builder,
  ) => builder,
): Promise<INestApplication<App>> {
  const moduleFixture = await customize(
    Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EMBEDDING_PROVIDER)
      .useValue(embedder),
  ).compile();
  const app = moduleFixture.createNestApplication<INestApplication<App>>({
    rawBody: true,
  });
  configureApplication(app, app.get(ConfigService<EnvironmentVariables, true>));
  await app.init();
  return app;
}
