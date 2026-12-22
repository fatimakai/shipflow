import {
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { EnvironmentVariables } from '../config/env.validation';
import type { PrismaService } from '../database/prisma.service';
import { DEMO_GUEST_EMAIL } from './guest.constants';
import { GuestService } from './guest.service';
import { TokenService } from './token.service';

const guestUser = {
  id: '0198-guest',
  email: DEMO_GUEST_EMAIL,
  displayName: 'Guest reviewer',
  avatarUrl: null,
};
const clockOnly = {
  doNotFake: [
    'nextTick',
    'setImmediate',
    'clearImmediate',
    'setTimeout',
    'clearTimeout',
    'setInterval',
    'clearInterval',
    'queueMicrotask',
  ],
} as const;

describe('GuestService', () => {
  function build(
    overrides: Partial<EnvironmentVariables> = {},
    user: typeof guestUser | null = guestUser,
  ) {
    const config = new ConfigService<EnvironmentVariables, true>({
      JWT_ACCESS_SECRET: 'unit-test-jwt-secret-that-is-at-least-32-characters',
      JWT_ACCESS_TTL_SECONDS: 900,
      DEPLOYMENT_PROFILE: 'public-demo',
      DEMO_GUEST_ENABLED: true,
      DEMO_GUEST_TOKEN_TTL_SECONDS: 1800,
      DEMO_GUEST_DAILY_SESSION_LIMIT: 300,
      ...overrides,
    });
    const findFirst = jest.fn().mockResolvedValue(user);
    // Any other model access is a write path this feature must not have.
    const models = { user: { findFirst } } as Record<string, unknown>;
    const prisma = new Proxy(models, {
      get: (target, key: string) => {
        if (key in target) return target[key];
        throw new Error(`Unexpected database access: ${key}`);
      },
    }) as unknown as PrismaService;
    const tokens = new TokenService(new JwtService(), config);

    return {
      service: new GuestService(prisma, tokens, config),
      tokens,
      findFirst,
    };
  }

  it('issues a 30 minute guest token without cookies, sessions or writes', async () => {
    const { service, tokens, findFirst } = build();
    const response = await service.startSession();
    const payload = await tokens.verifyAccessToken(response.accessToken);

    expect(response).toMatchObject({
      tokenType: 'Bearer',
      expiresIn: 1800,
      user: { email: DEMO_GUEST_EMAIL, emailVerified: true, isGuest: true },
    });
    expect(payload).toMatchObject({ sub: '0198-guest', guest: true });
    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(Object.keys(response)).not.toContain('refreshToken');
  });

  it.each([
    ['the flag is off', { DEMO_GUEST_ENABLED: false }],
    ['the profile is standard', { DEPLOYMENT_PROFILE: 'standard' }],
  ] as const)('answers 404 and reads nothing when %s', async (_name, env) => {
    const { service, findFirst } = build(env);

    await expect(service.startSession()).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(() => service.availability()).toThrow(NotFoundException);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('reports availability when enabled in the public demo', () => {
    expect(build().service.availability()).toEqual({ enabled: true });
  });

  it('stops at the daily limit with 429 and starts again the next UTC day', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-21T23:59:00Z'), ...clockOnly });

    try {
      const { service } = build({ DEMO_GUEST_DAILY_SESSION_LIMIT: 2 });

      await service.startSession();
      await service.startSession();
      await expect(service.startSession()).rejects.toMatchObject({
        status: 429,
      });

      jest.setSystemTime(new Date('2026-12-22T00:00:01Z'));

      await expect(service.startSession()).resolves.toBeDefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not spend a session when the demo user is missing', async () => {
    const { service, findFirst } = build({ DEMO_GUEST_DAILY_SESSION_LIMIT: 1 });

    findFirst.mockResolvedValueOnce(null);

    await expect(service.startSession()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(service.startSession()).resolves.toBeDefined();
    await expect(service.startSession()).rejects.toBeInstanceOf(HttpException);
  });
});
