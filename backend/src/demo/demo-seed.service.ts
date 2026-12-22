import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isGuestAccessAvailable } from '../auth/guest-availability';
import {
  DEMO_GUEST_DISPLAY_NAME,
  DEMO_GUEST_EMAIL,
} from '../auth/guest.constants';
import type { EnvironmentVariables } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';
import {
  BillingInterval,
  MembershipRole,
  PlanCode,
  SubscriptionStatus,
} from '../generated/prisma/enums';
import { NOTIFICATION_RETENTION_DAYS } from '../notifications/notification.constants';
import {
  DEMO_DEDUPE_PREFIX,
  DEMO_MEMBERS,
  DEMO_NOTIFICATIONS,
  DEMO_ORGANIZATION_NAME,
  DEMO_ORGANIZATION_SLUG,
  DEMO_STRIPE_CUSTOMER_ID,
  DEMO_STRIPE_PRICE_ID,
  DEMO_STRIPE_SUBSCRIPTION_ID,
} from './demo-seed.data';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export type DemoSeedResult = 'seeded' | 'already-seeded' | 'plan-missing';

/**
 * Creates the fictional demo workspace the read-only guest looks at.
 *
 * It runs once when the application starts, never on a timer, and only in the
 * public demo with guest sessions switched on. It reads first and writes only
 * what is missing, so a normal restart performs no writes. Every insert is
 * `INSERT ... ON CONFLICT DO NOTHING` against a unique key (email, slug,
 * organization and user, Stripe ids, user and dedupe key), so two instances
 * starting at once cannot create duplicates or fail.
 *
 * No audit events are seeded: guests cannot read the audit log, and an audit
 * row has no unique key to deduplicate on.
 */
@Injectable()
export class DemoSeedService implements OnApplicationBootstrap {
  private readonly logger = new Logger(DemoSeedService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!isGuestAccessAvailable(this.config)) return;

    try {
      const result = await this.seed();
      this.logger.log({ event: 'demo.seed', result });
    } catch {
      // The app must still start; the guest endpoint answers 503 until the
      // data exists, and the next start tries again.
      this.logger.error('Failed to seed the guest demo workspace');
    }
  }

  async seed(): Promise<DemoSeedResult> {
    if (await this.isComplete()) return 'already-seeded';

    const plan = await this.prisma.plan.findUnique({
      where: { code: PlanCode.PRO },
      select: { id: true },
    });

    if (!plan) return 'plan-missing';

    const now = Date.now();
    const people = [
      {
        email: DEMO_GUEST_EMAIL,
        displayName: DEMO_GUEST_DISPLAY_NAME,
        role: MembershipRole.VIEWER,
      },
      ...DEMO_MEMBERS,
    ];

    await this.prisma.user.createMany({
      data: people.map((person) => ({
        email: person.email,
        displayName: person.displayName,
        emailVerifiedAt: new Date(now),
      })),
      skipDuplicates: true,
    });

    const users = await this.prisma.user.findMany({
      where: { email: { in: people.map((person) => person.email) } },
      select: { id: true, email: true },
    });
    const idOf = (email: string): string => {
      const user = users.find((candidate) => candidate.email === email);
      if (!user) throw new Error('A demo user is missing');
      return user.id;
    };
    const ownerId = idOf(DEMO_MEMBERS[0].email);
    const guestId = idOf(DEMO_GUEST_EMAIL);

    await this.prisma.organization.createMany({
      data: [
        {
          name: DEMO_ORGANIZATION_NAME,
          slug: DEMO_ORGANIZATION_SLUG,
          ownerId,
        },
      ],
      skipDuplicates: true,
    });
    const organization = await this.prisma.organization.findUniqueOrThrow({
      where: { slug: DEMO_ORGANIZATION_SLUG },
      select: { id: true },
    });

    await this.prisma.membership.createMany({
      data: people.map((person) => ({
        organizationId: organization.id,
        userId: idOf(person.email),
        role: person.role,
      })),
      skipDuplicates: true,
    });

    await this.prisma.stripeCustomer.createMany({
      data: [
        {
          organizationId: organization.id,
          stripeCustomerId: DEMO_STRIPE_CUSTOMER_ID,
        },
      ],
      skipDuplicates: true,
    });
    await this.prisma.subscription.createMany({
      data: [
        {
          organizationId: organization.id,
          planId: plan.id,
          stripeSubscriptionId: DEMO_STRIPE_SUBSCRIPTION_ID,
          stripePriceId: DEMO_STRIPE_PRICE_ID,
          interval: BillingInterval.ANNUAL,
          status: SubscriptionStatus.ACTIVE,
          automaticTaxEnabled: false,
          currentPeriodStart: new Date(now - 30 * DAY_MS),
          currentPeriodEnd: new Date(now + 335 * DAY_MS),
          lastStripeEventCreatedAt: new Date(now),
        },
      ],
      skipDuplicates: true,
    });

    await this.prisma.notificationPreference.createMany({
      data: [{ userId: guestId, organizationEnabled: true }],
      skipDuplicates: true,
    });
    await this.prisma.notification.createMany({
      data: DEMO_NOTIFICATIONS.map((notification) => {
        const createdAt = new Date(now - notification.hoursAgo * HOUR_MS);

        return {
          userId: guestId,
          organizationId: organization.id,
          category: notification.category,
          type: notification.type,
          title: notification.title,
          message: notification.message,
          actionPath: notification.actionPath,
          dedupeKey: `${DEMO_DEDUPE_PREFIX}${notification.key}`,
          readAt: notification.read ? new Date(now - HOUR_MS) : null,
          createdAt,
          expiresAt: new Date(
            createdAt.getTime() + NOTIFICATION_RETENTION_DAYS * DAY_MS,
          ),
        };
      }),
      skipDuplicates: true,
    });

    return 'seeded';
  }

  /** Reads only. True when nothing needs inserting. */
  private async isComplete(): Promise<boolean> {
    const emails = [DEMO_GUEST_EMAIL, ...DEMO_MEMBERS.map((m) => m.email)];
    const [users, organization, notifications] = await Promise.all([
      this.prisma.user.count({ where: { email: { in: emails } } }),
      this.prisma.organization.findUnique({
        where: { slug: DEMO_ORGANIZATION_SLUG },
        select: {
          _count: { select: { memberships: true } },
          subscription: { select: { id: true } },
          stripeCustomer: { select: { id: true } },
        },
      }),
      this.prisma.notification.count({
        where: {
          dedupeKey: { startsWith: DEMO_DEDUPE_PREFIX },
          expiresAt: { gt: new Date() },
        },
      }),
    ]);

    return (
      users === emails.length &&
      organization !== null &&
      organization._count.memberships >= emails.length &&
      organization.subscription !== null &&
      organization.stripeCustomer !== null &&
      notifications >= DEMO_NOTIFICATIONS.length
    );
  }
}
