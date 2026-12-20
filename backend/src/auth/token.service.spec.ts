import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { EnvironmentVariables } from '../config/env.validation';
import { TokenService } from './token.service';

describe('TokenService', () => {
  const configService = new ConfigService<EnvironmentVariables, true>({
    JWT_ACCESS_SECRET: 'unit-test-jwt-secret-that-is-at-least-32-characters',
    JWT_ACCESS_TTL_SECONDS: 900,
    REFRESH_TOKEN_TTL_DAYS: 30,
  });
  const service = new TokenService(new JwtService(), configService);

  it('signs and verifies typed access tokens', async () => {
    const token = await service.signAccessToken({
      id: '0198-identifier',
      email: 'user@example.test',
    });

    await expect(service.verifyAccessToken(token)).resolves.toMatchObject({
      sub: '0198-identifier',
      email: 'user@example.test',
      type: 'access',
    });
  });

  it('marks guest tokens with the guest claim and a short lifetime', async () => {
    const token = await service.signGuestAccessToken(
      { id: '0198-guest', email: 'guest@demo.shipflow.invalid' },
      1800,
    );
    const payload = await service.verifyAccessToken(token);
    const claims = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString('utf8'),
    ) as { exp: number; iat: number };

    expect(payload.guest).toBe(true);
    expect(claims.exp - claims.iat).toBe(1800);
  });

  it('never marks an ordinary access token as a guest token', async () => {
    const token = await service.signAccessToken({
      id: '0198-identifier',
      email: 'user@example.test',
    });

    expect((await service.verifyAccessToken(token)).guest).toBeUndefined();
  });

  it('rejects a guest token once it has expired', async () => {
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
      const token = await service.signGuestAccessToken(
        { id: '0198-guest', email: 'guest@demo.shipflow.invalid' },
        60,
      );

      await expect(service.verifyAccessToken(token)).resolves.toBeDefined();

      jest.setSystemTime(new Date('2026-12-21T10:01:01Z'));

      await expect(service.verifyAccessToken(token)).rejects.toThrow(
        'Invalid or expired access token',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects a token whose guest claim is not exactly true', async () => {
    const jwt = new JwtService();
    const forged = await jwt.signAsync(
      {
        sub: '0198-guest',
        email: 'guest@demo.shipflow.invalid',
        type: 'access',
        jti: 'forged',
        guest: 'yes',
      },
      {
        algorithm: 'HS256',
        expiresIn: 60,
        secret: 'unit-test-jwt-secret-that-is-at-least-32-characters',
      },
    );

    await expect(service.verifyAccessToken(forged)).rejects.toThrow(
      'Invalid or expired access token',
    );
  });

  it('rejects a guest token signed with another secret', async () => {
    const jwt = new JwtService();
    const forged = await jwt.signAsync(
      {
        sub: '0198-guest',
        email: 'guest@demo.shipflow.invalid',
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

    await expect(service.verifyAccessToken(forged)).rejects.toThrow(
      'Invalid or expired access token',
    );
  });

  it('creates opaque tokens and stable non-reversible hashes', () => {
    const token = service.createOpaqueToken();

    expect(token).toHaveLength(43);
    expect(service.hashOpaqueToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(service.hashOpaqueToken(token)).not.toBe(token);
  });

  it('rejects an invalid access token', async () => {
    await expect(service.verifyAccessToken('invalid')).rejects.toThrow(
      'Invalid or expired access token',
    );
  });
});
