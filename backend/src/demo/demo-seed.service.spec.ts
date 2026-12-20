import { ConfigService } from '@nestjs/config';
import { DEMO_GUEST_EMAIL } from '../auth/guest.constants';
import type { EnvironmentVariables } from '../config/env.validation';
import type { PrismaService } from '../database/prisma.service';
import { DEMO_MEMBERS, DEMO_NOTIFICATIONS } from './demo-seed.data';
import { DemoSeedService } from './demo-seed.service';

type Mock = jest.Mock;

describe('DemoSeedService', () => {
  const emailCount = DEMO_MEMBERS.length + 1;

  function build(
    env: Partial<EnvironmentVariables> = {},
    state: { complete?: boolean; plan?: boolean } = {},
  ) {
    const complete = state.complete ?? false;
    const config = new ConfigService<EnvironmentVariables, true>({
      DEPLOYMENT_PROFILE: 'public-demo',
      DEMO_GUEST_ENABLED: true,
      ...env,
    });
    const people = [DEMO_GUEST_EMAIL, ...DEMO_MEMBERS.map((m) => m.email)];
    const createMany = (): Mock => jest.fn().mockResolvedValue({ count: 0 });
    const prisma = {
      user: {
        count: jest.fn().mockResolvedValue(complete ? emailCount : 0),
        createMany: createMany(),
        findMany: jest
          .fn()
          .mockResolvedValue(
            people.map((email, index) => ({ id: `user-${index}`, email })),
          ),
      },
      organization: {
        findUnique: jest.fn().mockResolvedValue(
          complete
            ? {
                _count: { memberships: emailCount },
                subscription: { id: 's' },
                stripeCustomer: { id: 'c' },
              }
            : null,
        ),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'org-1' }),
        createMany: createMany(),
      },
      membership: { createMany: createMany() },
      stripeCustomer: { createMany: createMany() },
      subscription: { createMany: createMany() },
      notificationPreference: { createMany: createMany() },
      notification: {
        count: jest
          .fn()
          .mockResolvedValue(complete ? DEMO_NOTIFICATIONS.length : 0),
        createMany: createMany(),
      },
      plan: {
        findUnique: jest
          .fn()
          .mockResolvedValue(state.plan === false ? null : { id: 'plan-pro' }),
      },
    };

    return {
      prisma,
      service: new DemoSeedService(prisma as unknown as PrismaService, config),
    };
  }

  const writers = (prisma: ReturnType<typeof build>['prisma']): Mock[] => [
    prisma.user.createMany,
    prisma.organization.createMany,
    prisma.membership.createMany,
    prisma.stripeCustomer.createMany,
    prisma.subscription.createMany,
    prisma.notificationPreference.createMany,
    prisma.notification.createMany,
  ];

  it('writes nothing when the demo workspace is already complete', async () => {
    const { service, prisma } = build({}, { complete: true });

    await expect(service.seed()).resolves.toBe('already-seeded');

    for (const write of writers(prisma)) {
      expect(write).not.toHaveBeenCalled();
    }
    expect(prisma.plan.findUnique).not.toHaveBeenCalled();
  });

  it('inserts every row with skipDuplicates so concurrent starts cannot clash', async () => {
    const { service, prisma } = build();

    await expect(service.seed()).resolves.toBe('seeded');

    for (const write of writers(prisma)) {
      expect(write).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith(
        expect.objectContaining({ skipDuplicates: true }),
      );
    }
  });

  it('seeds the guest as a Viewer next to the fictional members, with no audit events', async () => {
    const { service, prisma } = build();

    await service.seed();

    const memberships = (
      prisma.membership.createMany.mock.calls[0] as [
        { data: Array<{ role: string }> },
      ]
    )[0].data;

    expect(memberships).toHaveLength(emailCount);
    expect(memberships.map((m) => m.role).sort()).toEqual(
      ['ADMIN', 'MEMBER', 'MEMBER', 'OWNER', 'VIEWER', 'VIEWER'].sort(),
    );
    expect(Object.keys(prisma)).not.toContain('auditLog');
  });

  it('does not seed or even read when guest sessions are off', async () => {
    for (const env of [
      { DEMO_GUEST_ENABLED: false },
      { DEPLOYMENT_PROFILE: 'standard' as const },
    ]) {
      const { service, prisma } = build(env);

      await service.onApplicationBootstrap();

      expect(prisma.user.count).not.toHaveBeenCalled();
      for (const write of writers(prisma)) {
        expect(write).not.toHaveBeenCalled();
      }
    }
  });

  it('reports a missing plan without writing', async () => {
    const { service, prisma } = build({}, { plan: false });

    await expect(service.seed()).resolves.toBe('plan-missing');
    for (const write of writers(prisma)) {
      expect(write).not.toHaveBeenCalled();
    }
  });

  it('never stops the application from starting when seeding fails', async () => {
    const { service, prisma } = build();

    prisma.user.count.mockRejectedValue(new Error('database unavailable'));

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});
