import {
  MembershipRole,
  NotificationCategory,
  NotificationType,
} from '../generated/prisma/enums';

/** Every identifier below belongs to the fictional demo workspace. */
export const DEMO_EMAIL_DOMAIN = 'demo.shipflow.invalid';
export const DEMO_ORGANIZATION_SLUG = 'demo-workspace';
export const DEMO_ORGANIZATION_NAME = 'Harbor & Lane Freight (demo)';
export const DEMO_DEDUPE_PREFIX = 'demo-seed:';
export const DEMO_STRIPE_CUSTOMER_ID = 'cus_demo_seed_000001';
export const DEMO_STRIPE_SUBSCRIPTION_ID = 'sub_demo_seed_000001';
export const DEMO_STRIPE_PRICE_ID = 'price_demo_seed_000001';

export interface DemoMember {
  email: string;
  displayName: string;
  role: MembershipRole;
}

/** The guest itself is added by the service; it is not listed here. */
export const DEMO_MEMBERS: readonly DemoMember[] = [
  {
    email: `maya.chen@${DEMO_EMAIL_DOMAIN}`,
    displayName: 'Maya Chen',
    role: MembershipRole.OWNER,
  },
  {
    email: `daniel.okafor@${DEMO_EMAIL_DOMAIN}`,
    displayName: 'Daniel Okafor',
    role: MembershipRole.ADMIN,
  },
  {
    email: `priya.nair@${DEMO_EMAIL_DOMAIN}`,
    displayName: 'Priya Nair',
    role: MembershipRole.MEMBER,
  },
  {
    email: `lucas.meyer@${DEMO_EMAIL_DOMAIN}`,
    displayName: 'Lucas Meyer',
    role: MembershipRole.MEMBER,
  },
  {
    email: `sofia.alvarez@${DEMO_EMAIL_DOMAIN}`,
    displayName: 'Sofia Alvarez',
    role: MembershipRole.VIEWER,
  },
];

export interface DemoNotification {
  key: string;
  category: NotificationCategory;
  type: NotificationType;
  title: string;
  message: string;
  actionPath: string;
  hoursAgo: number;
  read: boolean;
}

export const DEMO_NOTIFICATIONS: readonly DemoNotification[] = [
  {
    key: 'joined-priya',
    category: NotificationCategory.ORGANIZATION,
    type: NotificationType.ORGANIZATION_INVITATION_ACCEPTED,
    title: 'Priya Nair joined the workspace',
    message: 'Priya accepted an invitation and is now a Member.',
    actionPath: '/team',
    hoursAgo: 3,
    read: false,
  },
  {
    key: 'role-lucas',
    category: NotificationCategory.ORGANIZATION,
    type: NotificationType.ORGANIZATION_ROLE_CHANGED,
    title: 'Lucas Meyer is now a Member',
    message: "Daniel Okafor changed Lucas Meyer's role to Member.",
    actionPath: '/team',
    hoursAgo: 27,
    read: false,
  },
  {
    key: 'plan-pro',
    category: NotificationCategory.BILLING,
    type: NotificationType.BILLING_TRIAL_STARTED,
    title: 'Pro plan is active',
    message: 'The workspace is on the Pro plan (Stripe test mode).',
    actionPath: '/billing',
    hoursAgo: 72,
    read: false,
  },
  {
    key: 'joined-sofia',
    category: NotificationCategory.ORGANIZATION,
    type: NotificationType.ORGANIZATION_INVITATION_ACCEPTED,
    title: 'Sofia Alvarez joined as a Viewer',
    message: 'Sofia accepted an invitation and can view the workspace.',
    actionPath: '/team',
    hoursAgo: 120,
    read: true,
  },
];
