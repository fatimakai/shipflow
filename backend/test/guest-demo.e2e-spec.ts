import './support/public-demo-env';
import { randomUUID } from 'node:crypto';
import {
  RequestMethod,
  type INestApplication,
  type Type,
} from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { DiscoveryService, ModulesContainer, Reflector } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApplication } from '../src/app.setup';
import { AccessTokenGuard } from '../src/auth/access-token.guard';
import {
  GUEST_ACCESS_KEY,
  type GuestAccessMode,
} from '../src/auth/guest-access.decorator';
import { DEMO_GUEST_EMAIL } from '../src/auth/guest.constants';
import {
  DEMO_DEDUPE_PREFIX,
  DEMO_EMAIL_DOMAIN,
  DEMO_NOTIFICATIONS,
  DEMO_ORGANIZATION_SLUG,
} from '../src/demo/demo-seed.data';
import { DemoSeedService } from '../src/demo/demo-seed.service';
import { TokenService } from '../src/auth/token.service';
import { GUEST_CAPABILITIES } from '../src/authorization/authorization.service';
import { EnvironmentVariables } from '../src/config/env.validation';
import { PrismaService } from '../src/database/prisma.service';
import {
  MembershipRole,
  NotificationCategory,
  NotificationType,
} from '../src/generated/prisma/enums';

interface GuestSessionBody {
  accessToken: string;
  tokenType: string;
  expiresIn: number;
  user: { id: string; email: string; isGuest: boolean; emailVerified: boolean };
}

interface RouteUnderTest {
  method: string;
  path: string;
  mode: GuestAccessMode | undefined;
  needsToken: boolean;
}

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

describe('Read-only guest demo (e2e, public-demo profile)', () => {
  const marker = randomUUID();
  const startedAt = new Date();
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let tokens: TokenService;
  let config: ConfigService<EnvironmentVariables, true>;
  let guest: { id: string; email: string };
  let ownerId: string;
  let outsiderId: string;
  let organizationId: string;
  let otherOrganizationId: string;
  let guestToken: string;
  let originalGetOrThrow: ConfigService<
    EnvironmentVariables,
    true
  >['getOrThrow'];

  const http = () => request(app.getHttpServer());

  /** Overrides some configuration values for one test. */
  function overrideConfig(values: Record<string, unknown>): void {
    const lookup = (key: string): unknown =>
      key in values ? values[key] : originalGetOrThrow(key as never);

    jest.spyOn(config, 'getOrThrow').mockImplementation(lookup);
  }

  const send = (method: string, path: string): request.Test => {
    const server = app.getHttpServer();
    let pending: request.Test;

    switch (method) {
      case 'GET':
        pending = request(server).get(path);
        break;
      case 'POST':
        pending = request(server).post(path);
        break;
      case 'PUT':
        pending = request(server).put(path);
        break;
      case 'PATCH':
        pending = request(server).patch(path);
        break;
      case 'DELETE':
        pending = request(server).delete(path);
        break;
      default:
        throw new Error(`Unsupported method ${method}`);
    }

    return pending
      .auth(guestToken, { type: 'bearer' })
      .send(method === 'GET' ? undefined : {});
  };

  const guestWindow = () =>
    prisma.auditLog.count({
      where: {
        OR: [
          { actorUserId: guest.id },
          { organizationId },
          { organizationId: otherOrganizationId },
        ],
      },
    });

  const demoRows = async () => {
    const organization = await prisma.organization.findUnique({
      where: { slug: DEMO_ORGANIZATION_SLUG },
      include: {
        memberships: { include: { user: true } },
        subscription: { include: { plan: true } },
        stripeCustomer: true,
      },
    });
    const notifications = await prisma.notification.count({
      where: { dedupeKey: { startsWith: DEMO_DEDUPE_PREFIX } },
    });
    const users = await prisma.user.count({
      where: { email: { endsWith: `@${DEMO_EMAIL_DOMAIN}` } },
    });

    return { organization, notifications, users };
  };

  function discoverRoutes(): RouteUnderTest[] {
    const reflector = app.get(Reflector);
    const routes: RouteUnderTest[] = [];

    const discovery = new DiscoveryService(app.get(ModulesContainer));

    for (const wrapper of discovery.getControllers()) {
      const controller = wrapper.metatype as Type<unknown> | null;
      if (!controller) continue;
      const controllerPath = Reflect.getMetadata(
        PATH_METADATA,
        controller,
      ) as string;

      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        const handler = Object.getOwnPropertyDescriptor(
          controller.prototype,
          name,
        )?.value as (() => unknown) | undefined;
        if (typeof handler !== 'function') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as
          RequestMethod | undefined;
        if (method === undefined) continue;
        const methodPath =
          (Reflect.getMetadata(PATH_METADATA, handler) as string) ?? '';
        const guards = [
          ...((Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[]) ??
            []),
          ...((Reflect.getMetadata(GUARDS_METADATA, controller) as unknown[]) ??
            []),
        ];
        const path = `/api/v1/${controllerPath}/${methodPath}`
          .replace(/\/+/g, '/')
          .replace(/\/$/, '')
          .replace(':organizationId', organizationId)
          .replace(/:\w+/g, () => randomUUID());

        routes.push({
          method: RequestMethod[method],
          path,
          mode: reflector.getAllAndOverride<GuestAccessMode | undefined>(
            GUEST_ACCESS_KEY,
            [handler, controller],
          ),
          needsToken: guards.includes(AccessTokenGuard),
        });
      }
    }

    return routes;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication({ rawBody: true });
    config = app.get(ConfigService<EnvironmentVariables, true>);
    originalGetOrThrow = config.getOrThrow.bind(config);
    configureApplication(app, config);
    await app.init();
    prisma = app.get(PrismaService);
    tokens = app.get(TokenService);

    const existing = await prisma.user.findUnique({
      where: { email: DEMO_GUEST_EMAIL },
    });
    guest =
      existing ??
      (await prisma.user.create({
        data: {
          email: DEMO_GUEST_EMAIL,
          displayName: 'Guest reviewer',
          emailVerifiedAt: new Date(),
        },
      }));
    const [owner, outsider] = await Promise.all(
      ['owner', 'outsider'].map((name) =>
        prisma.user.create({
          data: {
            email: `${name}-${marker}@example.test`,
            emailVerifiedAt: new Date(),
          },
        }),
      ),
    );
    ownerId = owner.id;
    outsiderId = outsider.id;
    const organization = await prisma.organization.create({
      data: {
        name: `Guest Demo ${marker}`,
        slug: `guest-demo-${marker}`,
        ownerId,
        memberships: {
          create: [
            { userId: ownerId, role: MembershipRole.OWNER },
            { userId: guest.id, role: MembershipRole.VIEWER },
          ],
        },
      },
    });
    organizationId = organization.id;
    const other = await prisma.organization.create({
      data: {
        name: `Not For Guests ${marker}`,
        slug: `not-for-guests-${marker}`,
        ownerId: outsiderId,
        memberships: {
          create: [{ userId: outsiderId, role: MembershipRole.OWNER }],
        },
      },
    });
    otherOrganizationId = other.id;
    await prisma.notification.create({
      data: {
        userId: guest.id,
        organizationId,
        category: NotificationCategory.ORGANIZATION,
        type: NotificationType.ORGANIZATION_OWNERSHIP_TRANSFERRED,
        title: 'Welcome to the demo',
        message: 'This notification is seeded for the guest.',
        dedupeKey: `guest-e2e-${marker}`,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });
  });

  beforeEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await prisma.notification.deleteMany({
      where: { dedupeKey: { startsWith: `guest-e2e-${marker}` } },
    });
    await prisma.organization.deleteMany({
      where: {
        OR: [
          { id: { in: [organizationId, otherOrganizationId] } },
          // The workspace the application seeded at boot, only if this run made it.
          { slug: DEMO_ORGANIZATION_SLUG, createdAt: { gte: startedAt } },
        ],
      },
    });
    await prisma.user.deleteMany({
      where: {
        OR: [
          { email: { contains: marker } },
          {
            email: { endsWith: `@${DEMO_EMAIL_DOMAIN}` },
            createdAt: { gte: startedAt },
          },
        ],
      },
    });
    await app.close();
  });

  describe('starting a session', () => {
    it('reports availability and issues a 30 minute token with no cookie, session or audit row', async () => {
      await http().get('/api/v1/auth/guest').expect(200, { enabled: true });
      const sessionsBefore = await prisma.session.count({
        where: { userId: guest.id },
      });
      const auditBefore = await guestWindow();
      const lastLoginBefore = (
        await prisma.user.findUniqueOrThrow({ where: { id: guest.id } })
      ).lastLoginAt;

      const response = await http().post('/api/v1/auth/guest').expect(200);
      const body = response.body as GuestSessionBody;
      guestToken = body.accessToken;

      expect(body).toMatchObject({
        tokenType: 'Bearer',
        expiresIn: 1800,
        user: { email: DEMO_GUEST_EMAIL, isGuest: true, emailVerified: true },
      });
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(JSON.stringify(body)).not.toMatch(/refresh/i);
      expect(await prisma.session.count({ where: { userId: guest.id } })).toBe(
        sessionsBefore,
      );
      expect(await guestWindow()).toBe(auditBefore);
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id: guest.id } }))
          .lastLoginAt,
      ).toEqual(lastLoginBefore);
    });

    it('does not allow a normal login for the guest account', async () => {
      await http()
        .post('/api/v1/auth/login')
        .send({ email: DEMO_GUEST_EMAIL, password: 'any-password-at-all-123' })
        .expect(401);
    });

    it('refuses a start that comes from another site', async () => {
      await http()
        .post('/api/v1/auth/guest')
        .set('Sec-Fetch-Site', 'cross-site')
        .expect(403);
    });
  });

  describe('what a guest can read', () => {
    const get = (path: string) =>
      http().get(path).auth(guestToken, { type: 'bearer' });

    it('reads the profile, organization, members, billing and notifications', async () => {
      const me = await get('/api/v1/auth/me').expect(200);
      expect(me.body).toMatchObject({ email: DEMO_GUEST_EMAIL, isGuest: true });

      const list = await get('/api/v1/organizations').expect(200);
      const items = (
        list.body as {
          items: Array<{ id: string; currentUserCapabilities: string[] }>;
        }
      ).items;
      expect(items.map((item) => item.id)).toContain(organizationId);
      expect(items.map((item) => item.id)).not.toContain(otherOrganizationId);

      for (const item of items) {
        expect([...item.currentUserCapabilities].sort()).toEqual(
          [...GUEST_CAPABILITIES].sort(),
        );
      }

      await get(`/api/v1/organizations/${organizationId}`).expect(200);
      await get(`/api/v1/organizations/${organizationId}/members`).expect(200);
      await get(`/api/v1/organizations/${organizationId}/billing`).expect(200);
      const notifications = await get('/api/v1/notifications').expect(200);
      expect(
        (notifications.body as { items: Array<{ title: string }> }).items.map(
          (item) => item.title,
        ),
      ).toContain('Welcome to the demo');
      await get('/api/v1/notifications/unread-count').expect(200);
      await get('/api/v1/notifications/preferences').expect(200);
    });

    it("cannot see another organization's data, and the attempt writes no audit row", async () => {
      const before = await guestWindow();

      await get(`/api/v1/organizations/${otherOrganizationId}`).expect(404);
      await get(`/api/v1/organizations/${otherOrganizationId}/members`).expect(
        404,
      );

      expect(await guestWindow()).toBe(before);
    });
  });

  describe('what a guest cannot do', () => {
    it('gets 403 on every route that is not marked allow, and writes nothing', async () => {
      const routes = discoverRoutes();
      const denied = routes.filter(
        (route) => route.needsToken && route.mode !== 'allow',
      );
      const allowed = routes.filter((route) => route.mode === 'allow');
      const before = await guestWindow();
      const sessionsBefore = await prisma.session.count({
        where: { userId: guest.id },
      });

      expect(denied.length).toBeGreaterThan(30);
      expect(denied.some((route) => route.path.includes('/ai/chat'))).toBe(
        true,
      );
      expect(denied.some((route) => route.path.includes('/files'))).toBe(true);
      expect(allowed).toHaveLength(8);

      for (const route of denied) {
        const response = await send(route.method, route.path);

        // This run has AI off, so the notes routes do not exist at all; the
        // notes public-demo test covers the guest's 403 with AI on.
        expect({
          route: `${route.method} ${route.path}`,
          status: response.status,
        }).toEqual({
          route: `${route.method} ${route.path}`,
          status: route.path.includes('/notes') ? 404 : 403,
        });
      }

      for (const route of allowed) {
        const response = await http()
          .get(route.path)
          .auth(guestToken, { type: 'bearer' });

        expect({ route: route.path, status: response.status }).toEqual({
          route: route.path,
          status: 200,
        });
      }

      expect(await guestWindow()).toBe(before);
      expect(await prisma.session.count({ where: { userId: guest.id } })).toBe(
        sessionsBefore,
      );
    });

    it('changes no data: the guest membership, organization and notification are untouched', async () => {
      const snapshot = async () => ({
        memberships: await prisma.membership.count({
          where: { organizationId },
        }),
        organization: await prisma.organization.findUniqueOrThrow({
          where: { id: organizationId },
        }),
        unread: await prisma.notification.count({
          where: { userId: guest.id, readAt: null },
        }),
        user: await prisma.user.findUniqueOrThrow({ where: { id: guest.id } }),
      });
      const before = await snapshot();

      await http()
        .patch(`/api/v1/organizations/${organizationId}`)
        .auth(guestToken, { type: 'bearer' })
        .send({ name: 'Hijacked' })
        .expect(403);
      await http()
        .post('/api/v1/notifications/mark-all-read')
        .auth(guestToken, { type: 'bearer' })
        .send({})
        .expect(403);
      await http()
        .patch('/api/v1/auth/me')
        .auth(guestToken, { type: 'bearer' })
        .send({ displayName: 'Hijacked' })
        .expect(403);

      expect(await snapshot()).toEqual(before);
    });
  });

  describe('the seeded demo workspace', () => {
    it('was created when the application started', async () => {
      const { organization, notifications, users } = await demoRows();

      expect(organization).not.toBeNull();
      expect(organization?.memberships.map((m) => m.role).sort()).toEqual(
        ['ADMIN', 'MEMBER', 'MEMBER', 'OWNER', 'VIEWER', 'VIEWER'].sort(),
      );
      expect(organization?.subscription).toMatchObject({
        status: 'ACTIVE',
        interval: 'ANNUAL',
      });
      expect(organization?.subscription?.plan.code).toBe('PRO');
      expect(notifications).toBe(DEMO_NOTIFICATIONS.length);
      expect(users).toBe(6);

      // Nobody can sign in as a demo user: no password, no OAuth link, no session.
      const accounts = await prisma.user.findMany({
        where: { email: { endsWith: `@${DEMO_EMAIL_DOMAIN}` } },
        include: { oauthAccounts: true, sessions: true },
      });

      for (const account of accounts) {
        expect(account.passwordHash).toBeNull();
        expect(account.oauthAccounts).toHaveLength(0);
        expect(account.sessions).toHaveLength(0);
      }
    });

    it('lets a guest read it, billing included, without any Stripe call', async () => {
      const token = guestToken;
      const demo = (await demoRows()).organization;

      const members = await http()
        .get(`/api/v1/organizations/${demo?.id}/members`)
        .auth(token, { type: 'bearer' })
        .expect(200);
      const billing = await http()
        .get(`/api/v1/organizations/${demo?.id}/billing`)
        .auth(token, { type: 'bearer' })
        .expect(200);
      const notifications = await http()
        .get('/api/v1/notifications')
        .auth(token, { type: 'bearer' })
        .expect(200);

      expect((members.body as { items: unknown[] }).items).toHaveLength(6);
      expect(billing.body).toMatchObject({
        plan: { code: 'PRO' },
        subscriptionStatus: 'ACTIVE',
        hasPaidAccess: true,
      });
      expect(
        (notifications.body as { items: unknown[] }).items.length,
      ).toBeGreaterThanOrEqual(DEMO_NOTIFICATIONS.length);
    });

    it('writes nothing when it runs again', async () => {
      const seeder = app.get(DemoSeedService);
      const before = await demoRows();
      const touched = await prisma.user.findMany({
        where: { email: { endsWith: `@${DEMO_EMAIL_DOMAIN}` } },
        select: { id: true, updatedAt: true },
        orderBy: { id: 'asc' },
      });

      await expect(seeder.seed()).resolves.toBe('already-seeded');

      const after = await demoRows();
      expect(after.users).toBe(before.users);
      expect(after.notifications).toBe(before.notifications);
      expect(after.organization?.memberships).toHaveLength(6);
      expect(
        await prisma.user.findMany({
          where: { email: { endsWith: `@${DEMO_EMAIL_DOMAIN}` } },
          select: { id: true, updatedAt: true },
          orderBy: { id: 'asc' },
        }),
      ).toEqual(touched);
    });
  });

  describe('the kill switch and the profile', () => {
    it.each([
      ['DEMO_GUEST_ENABLED is false', { DEMO_GUEST_ENABLED: false }],
      ['the profile is not public-demo', { DEPLOYMENT_PROFILE: 'standard' }],
    ])(
      'answers 404 and rejects live guest tokens when %s',
      async (_name, values) => {
        const before = await guestWindow();

        overrideConfig(values);

        await http().post('/api/v1/auth/guest').expect(404);
        await http().get('/api/v1/auth/guest').expect(404);
        await http()
          .get('/api/v1/auth/me')
          .auth(guestToken, { type: 'bearer' })
          .expect(401);
        expect(await guestWindow()).toBe(before);
      },
    );
  });

  describe('expiry', () => {
    it('rejects a guest token after it expires', async () => {
      const shortLived = await tokens.signGuestAccessToken(guest, 1);

      await http()
        .get('/api/v1/auth/me')
        .auth(shortLived, { type: 'bearer' })
        .expect(200);
      await sleep(2200);
      await http()
        .get('/api/v1/auth/me')
        .auth(shortLived, { type: 'bearer' })
        .expect(401);
    });
  });

  describe('limits', () => {
    it('answers 429 once the daily session limit is reached', async () => {
      overrideConfig({ DEMO_GUEST_DAILY_SESSION_LIMIT: 1 });

      const response = await http().post('/api/v1/auth/guest').expect(429);

      expect(JSON.stringify(response.body)).toContain('daily limit');
    });

    it('throttles repeated starts per client', async () => {
      const statuses: number[] = [];

      for (let attempt = 0; attempt < 14; attempt += 1) {
        statuses.push((await http().post('/api/v1/auth/guest')).status);
      }

      expect(statuses).toContain(429);
      expect(
        statuses.filter((status) => status === 200).length,
      ).toBeLessThanOrEqual(10);
    });
  });

  describe('concurrent starts', () => {
    it('cannot be duplicated by several starts at once', async () => {
      const seeder = app.get(DemoSeedService);

      // Remove the seeded workspace, then start three seeders together.
      await prisma.organization.deleteMany({
        where: { slug: DEMO_ORGANIZATION_SLUG },
      });
      await prisma.user.deleteMany({
        where: { email: { endsWith: `@${DEMO_EMAIL_DOMAIN}` } },
      });

      const results = await Promise.all([
        seeder.seed(),
        seeder.seed(),
        seeder.seed(),
      ]);
      const { organization, notifications, users } = await demoRows();

      expect(results).toContain('seeded');
      expect(users).toBe(6);
      expect(notifications).toBe(DEMO_NOTIFICATIONS.length);
      expect(organization?.memberships).toHaveLength(6);
      expect(
        await prisma.organization.count({
          where: { slug: DEMO_ORGANIZATION_SLUG },
        }),
      ).toBe(1);
      expect(
        await prisma.subscription.count({
          where: { organizationId: organization?.id },
        }),
      ).toBe(1);
    });
  });
});
