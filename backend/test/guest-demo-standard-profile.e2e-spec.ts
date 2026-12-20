import './support/standard-profile-guest-flag-env';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApplication } from '../src/app.setup';
import { DEMO_GUEST_EMAIL } from '../src/auth/guest.constants';
import { TokenService } from '../src/auth/token.service';
import { EnvironmentVariables } from '../src/config/env.validation';

describe('Guest demo outside the public demo (e2e, standard profile, flag on)', () => {
  let app: INestApplication<App>;
  let tokens: TokenService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication({ rawBody: true });
    configureApplication(
      app,
      app.get(ConfigService<EnvironmentVariables, true>),
    );
    await app.init();
    tokens = app.get(TokenService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers 404 to both guest endpoints even though the flag is on', async () => {
    const config = app.get(ConfigService<EnvironmentVariables, true>);

    expect(config.getOrThrow('DEPLOYMENT_PROFILE')).toBe('standard');
    expect(config.getOrThrow('DEMO_GUEST_ENABLED')).toBe(true);

    await request(app.getHttpServer()).get('/api/v1/auth/guest').expect(404);
    await request(app.getHttpServer()).post('/api/v1/auth/guest').expect(404);
  });

  it('rejects a correctly signed guest token', async () => {
    const token = await tokens.signGuestAccessToken(
      { id: '01a29582-e624-781e-9736-9214529fc056', email: DEMO_GUEST_EMAIL },
      60,
    );

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .auth(token, { type: 'bearer' })
      .expect(401);
  });
});
