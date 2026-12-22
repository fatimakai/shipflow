import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { AuditService } from '../audit/audit.service';
import type { EnvironmentVariables } from '../config/env.validation';
import type { PrismaService } from '../database/prisma.service';
import { AccessTokenGuard } from './access-token.guard';
import { GuestAccess } from './guest-access.decorator';
import { DEMO_GUEST_EMAIL } from './guest.constants';
import { TokenService } from './token.service';

const secret = 'unit-test-jwt-secret-that-is-at-least-32-characters';

class RoutesController {
  @GuestAccess('allow')
  readable(): void {}

  @GuestAccess('deny')
  writable(): void {}

  unmarked(): void {}
}

// The function object itself, because the route marks are metadata on it.
function handlerOf(name: keyof RoutesController): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(
    RoutesController.prototype,
    name,
  );

  return descriptor?.value as () => void;
}

describe('AccessTokenGuard', () => {
  const jwt = new JwtService();
  const normalUser = {
    id: '0198-user',
    email: 'user@example.test',
    displayName: 'User',
    avatarUrl: null,
    emailVerifiedAt: new Date(),
  };
  const guestUser = {
    ...normalUser,
    id: '0198-guest',
    email: DEMO_GUEST_EMAIL,
    displayName: 'Guest reviewer',
  };

  function build(
    overrides: Partial<EnvironmentVariables> = {},
    user: typeof normalUser | null = guestUser,
  ) {
    const config = new ConfigService<EnvironmentVariables, true>({
      JWT_ACCESS_SECRET: secret,
      JWT_ACCESS_TTL_SECONDS: 900,
      REFRESH_TOKEN_TTL_DAYS: 30,
      DEPLOYMENT_PROFILE: 'public-demo',
      DEMO_GUEST_ENABLED: true,
      ...overrides,
    });
    const findFirst = jest.fn().mockResolvedValue(user);
    const recordSafely = jest.fn().mockResolvedValue(undefined);
    const tokens = new TokenService(jwt, config);
    const guard = new AccessTokenGuard(
      tokens,
      { user: { findFirst } } as unknown as PrismaService,
      { recordSafely } as unknown as AuditService,
      new Reflector(),
      config,
    );

    return { guard, tokens, findFirst, recordSafely };
  }

  function contextFor(
    handler: keyof RoutesController,
    token?: string,
  ): { context: ExecutionContext; request: Record<string, unknown> } {
    const request: Record<string, unknown> = {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      method: 'GET',
      path: '/x',
      get: () => undefined,
      socket: {},
    };
    const context = {
      getHandler: () => handlerOf(handler),
      getClass: () => RoutesController,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;

    return { context, request };
  }

  const guestToken = (tokens: TokenService, email = DEMO_GUEST_EMAIL) =>
    tokens.signGuestAccessToken({ id: '0198-guest', email }, 1800);

  it('authenticates an ordinary token as a non-guest on any route', async () => {
    const { guard, tokens } = build({}, normalUser);
    const token = await tokens.signAccessToken(normalUser);
    const { context, request } = contextFor('writable', token);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toMatchObject({ id: '0198-user', isGuest: false });
  });

  it('lets a guest token reach a route marked allow', async () => {
    const { guard, tokens, recordSafely } = build();
    const { context, request } = contextFor(
      'readable',
      await guestToken(tokens),
    );

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toMatchObject({ isGuest: true });
    expect(recordSafely).not.toHaveBeenCalled();
  });

  it.each(['writable', 'unmarked'] as const)(
    'denies a guest token on a %s route with 403, no lookup and no audit row',
    async (handler) => {
      const { guard, tokens, findFirst, recordSafely } = build();
      const { context } = contextFor(handler, await guestToken(tokens));

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(findFirst).not.toHaveBeenCalled();
      expect(recordSafely).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['the flag is off', { DEMO_GUEST_ENABLED: false }],
    ['the profile is not public-demo', { DEPLOYMENT_PROFILE: 'standard' }],
  ] as const)(
    'rejects a live guest token with 401 and no audit row when %s',
    async (_name, overrides) => {
      const { guard, tokens, recordSafely } = build(overrides);
      const { context } = contextFor('readable', await guestToken(tokens));

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(recordSafely).not.toHaveBeenCalled();
    },
  );

  it('audits a guest token that belongs to a different user', async () => {
    const { guard, tokens, recordSafely } = build({}, normalUser);
    const { context } = contextFor(
      'readable',
      await guestToken(tokens, 'user@example.test'),
    );

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(recordSafely).toHaveBeenCalledTimes(1);
  });

  it('still audits an invalid token', async () => {
    const { guard, recordSafely } = build();
    const { context } = contextFor('readable', 'not-a-token');

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(recordSafely).toHaveBeenCalledTimes(1);
  });

  it('still audits a forged guest token signed with another secret', async () => {
    const { guard, recordSafely } = build();
    const forged = await jwt.signAsync(
      {
        sub: '0198-guest',
        email: DEMO_GUEST_EMAIL,
        type: 'access',
        jti: 'forged',
        guest: true,
      },
      {
        algorithm: 'HS256',
        expiresIn: 60,
        secret: 'another-secret-that-is-also-at-least-32-characters',
      },
    );
    const { context } = contextFor('readable', forged);

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(recordSafely).toHaveBeenCalledTimes(1);
  });

  it('still audits an expired guest token', async () => {
    jest.useFakeTimers({
      now: new Date('2026-12-21T10:00:00Z'),
      // Only the clock is faked; the JWT library needs real async scheduling.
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
    });

    try {
      const { guard, tokens, recordSafely } = build();
      const token = await tokens.signGuestAccessToken(
        { id: '0198-guest', email: DEMO_GUEST_EMAIL },
        60,
      );

      jest.setSystemTime(new Date('2026-12-21T10:02:00Z'));

      const { context } = contextFor('readable', token);

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(recordSafely).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
