import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { RequestMethod, type Type } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { AiController } from '../ai/ai.controller';
import { AppController } from '../app.controller';
import { AUDIT_EVENT_METADATA } from '../audit/audit-event.decorator';
import { REQUIRED_CAPABILITIES_KEY } from '../authorization/authorization.constants';
import { GUEST_CAPABILITIES } from '../authorization/authorization.service';
import type { Capability } from '../authorization/capability';
import {
  BillingPlansController,
  OrganizationBillingController,
} from '../billing/billing.controller';
import { StripeWebhookController } from '../billing/stripe-webhook.controller';
import { ResendWebhookController } from '../email/resend-webhook.controller';
import { FilesController } from '../files/files.controller';
import { LocalFileContentController } from '../files/local-file-content.controller';
import { HealthController } from '../health/health.controller';
import { NotesController } from '../notes/notes.controller';
import { NotificationsController } from '../notifications/notifications.controller';
import { InvitationsController } from '../organizations/invitations.controller';
import { OrganizationsController } from '../organizations/organizations.controller';
import { AccessTokenGuard } from './access-token.guard';
import { AuthController } from './auth.controller';
import {
  GUEST_ACCESS_KEY,
  type GuestAccessMode,
} from './guest-access.decorator';
import { GuestController } from './guest.controller';
import { OAuthController } from './oauth.controller';
import { TwoFactorController } from './two-factor.controller';

/**
 * Every controller in the application. Adding a controller without listing it
 * here fails the completeness test below, which is what forces a new route to
 * be classified for the read-only guest.
 */
const CONTROLLERS: readonly Type<unknown>[] = [
  AiController,
  AppController,
  AuthController,
  BillingPlansController,
  FilesController,
  GuestController,
  HealthController,
  InvitationsController,
  LocalFileContentController,
  NotesController,
  NotificationsController,
  OAuthController,
  OrganizationBillingController,
  OrganizationsController,
  ResendWebhookController,
  StripeWebhookController,
  TwoFactorController,
];

/**
 * The only routes a guest may call. Widening this list is a deliberate,
 * reviewed change: every entry is a read.
 */
const EXPECTED_GUEST_ALLOWED = [
  'GET /auth/me',
  'GET /notifications',
  'GET /notifications/preferences',
  'GET /notifications/unread-count',
  'GET /organizations',
  'GET /organizations/:organizationId',
  'GET /organizations/:organizationId/billing',
  'GET /organizations/:organizationId/members',
];

interface RouteInfo {
  route: string;
  httpMethod: string;
  mode: GuestAccessMode | undefined;
  hasAccessTokenGuard: boolean;
  capabilities: Capability[];
  audited: boolean;
}

const reflector = new Reflector();

function joinPath(...parts: Array<string | undefined>): string {
  const joined = parts
    .filter((part): part is string => Boolean(part))
    .map((part) => part.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');

  return `/${joined}`;
}

function guardsOf(target: object): unknown[] {
  return (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[]) ?? [];
}

function describeRoutes(): RouteInfo[] {
  const routes: RouteInfo[] = [];

  for (const controller of CONTROLLERS) {
    const controllerPath = Reflect.getMetadata(
      PATH_METADATA,
      controller,
    ) as string;

    for (const name of Object.getOwnPropertyNames(controller.prototype)) {
      const descriptor = Object.getOwnPropertyDescriptor(
        controller.prototype,
        name,
      );
      const handler = descriptor?.value as (() => unknown) | undefined;

      if (typeof handler !== 'function') continue;

      const method = Reflect.getMetadata(METHOD_METADATA, handler) as
        RequestMethod | undefined;

      if (method === undefined) continue;

      const methodPath = Reflect.getMetadata(PATH_METADATA, handler) as string;
      const httpMethod = RequestMethod[method];
      const targets = [handler, controller];

      routes.push({
        route: `${httpMethod} ${joinPath(controllerPath, methodPath)}`,
        httpMethod,
        mode: reflector.getAllAndOverride<GuestAccessMode | undefined>(
          GUEST_ACCESS_KEY,
          targets,
        ),
        hasAccessTokenGuard: [
          ...guardsOf(handler),
          ...guardsOf(controller),
        ].includes(AccessTokenGuard),
        capabilities:
          reflector.getAllAndOverride<Capability[] | undefined>(
            REQUIRED_CAPABILITIES_KEY,
            targets,
          ) ?? [],
        audited:
          reflector.getAllAndOverride<unknown>(
            AUDIT_EVENT_METADATA,
            targets,
          ) !== undefined,
      });
    }
  }

  return routes;
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);

    if (statSync(path).isDirectory()) {
      return entry === 'generated' ? [] : sourceFiles(path);
    }

    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

describe('guest route matrix', () => {
  const routes = describeRoutes();

  it('covers every controller class in the source tree', () => {
    const listed = new Set(CONTROLLERS.map((controller) => controller.name));
    const declared = sourceFiles(join(__dirname, '..')).flatMap((file) => {
      const source = readFileSync(file, 'utf8');
      return [
        ...source.matchAll(/@Controller\([\s\S]*?\)\s*export class (\w+)/g),
      ].map(
        (match) => `${match[1]} (${relative(join(__dirname, '..'), file)})`,
      );
    });

    expect(declared.length).toBeGreaterThan(0);

    for (const entry of declared) {
      expect(listed.has(entry.split(' ')[0])).toBe(true);
    }

    expect(declared).toHaveLength(CONTROLLERS.length);
  });

  it('finds routes on every controller', () => {
    expect(routes.length).toBeGreaterThan(40);
  });

  it('has a unique route key for every route', () => {
    expect(new Set(routes.map((route) => route.route)).size).toBe(
      routes.length,
    );
  });

  it('classifies every route as allow, deny or public', () => {
    const unclassified = routes
      .filter((route) => route.mode === undefined)
      .map((route) => route.route);

    expect(unclassified).toEqual([]);
  });

  it('allows a guest on exactly the reviewed read routes', () => {
    const allowed = routes
      .filter((route) => route.mode === 'allow')
      .map((route) => route.route)
      .sort();

    expect(allowed).toEqual([...EXPECTED_GUEST_ALLOWED].sort());
  });

  it('allows only GET routes', () => {
    const nonRead = routes.filter(
      (route) => route.mode === 'allow' && route.httpMethod !== 'GET',
    );

    expect(nonRead.map((route) => route.route)).toEqual([]);
  });

  it('allows only routes whose required capabilities the guest holds', () => {
    for (const route of routes.filter((item) => item.mode === 'allow')) {
      for (const capability of route.capabilities) {
        expect(GUEST_CAPABILITIES).toContain(capability);
      }
    }
  });

  it('never allows a guest on an audited (writing) route', () => {
    const audited = routes.filter(
      (route) => route.mode === 'allow' && route.audited,
    );

    expect(audited.map((route) => route.route)).toEqual([]);
  });

  it('marks a route public exactly when it has no access token guard', () => {
    const mismatched = routes.filter(
      (route) => (route.mode === 'public') === route.hasAccessTokenGuard,
    );

    expect(mismatched.map((route) => route.route)).toEqual([]);
  });

  it('denies every AI, note, file, billing-write and invitation route', () => {
    const mustDeny = routes.filter(
      (route) =>
        route.route.includes('/ai/') ||
        route.route.includes('/notes') ||
        route.route.includes('/files') ||
        route.route.includes('/invitations') ||
        route.route.endsWith('/checkout-session') ||
        route.route.endsWith('/portal-session'),
    );

    expect(mustDeny.length).toBeGreaterThan(5);
    expect(
      mustDeny.filter((route) => route.mode === 'allow').map((r) => r.route),
    ).toEqual([]);
  });

  it('denies every non-GET route that needs a token', () => {
    const writes = routes.filter(
      (route) => route.httpMethod !== 'GET' && route.hasAccessTokenGuard,
    );

    expect(writes.length).toBeGreaterThan(20);
    expect(writes.filter((route) => route.mode !== 'deny')).toEqual([]);
  });
});
