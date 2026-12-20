import { ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { GuestController } from './guest.controller';
import type { GuestService } from './guest.service';

describe('GuestController', () => {
  const startSession = jest.fn().mockResolvedValue({ accessToken: 'token' });
  const assertAvailable = jest.fn();
  const controller = new GuestController({
    startSession,
    assertAvailable,
    availability: () => ({ enabled: true }),
  } as unknown as GuestService);
  const requestFrom = (site?: string) =>
    ({ get: () => site }) as unknown as Request;

  beforeEach(() => {
    startSession.mockClear();
    assertAvailable.mockClear();
  });

  it.each([undefined, 'same-origin', 'same-site', 'none'])(
    'starts a session for Sec-Fetch-Site %s',
    async (site) => {
      await expect(controller.startSession(requestFrom(site))).resolves.toEqual(
        { accessToken: 'token' },
      );
    },
  );

  it('refuses a cross-site start without starting a session', () => {
    expect(() => controller.startSession(requestFrom('cross-site'))).toThrow(
      ForbiddenException,
    );
    expect(startSession).not.toHaveBeenCalled();
  });

  it('answers 404 before the origin check when guests are off', () => {
    assertAvailable.mockImplementationOnce(() => {
      throw new Error('not found');
    });

    expect(() => controller.startSession(requestFrom('cross-site'))).toThrow(
      'not found',
    );
  });
});
