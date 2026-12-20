import { SetMetadata } from '@nestjs/common';

export const GUEST_ACCESS_KEY = 'guest-access';

/**
 * How a route treats the read-only demo guest.
 *
 * - `allow`: a guest token may call it (read-only routes only).
 * - `deny`: a guest token gets 403.
 * - `public`: the route needs no access token, so a guest token is irrelevant.
 *
 * Every route carries exactly one mark. A route with no mark is denied to
 * guests, and the route-matrix test fails until it is classified.
 */
export type GuestAccessMode = 'allow' | 'deny' | 'public';

export const GuestAccess = (
  mode: GuestAccessMode,
): ClassDecorator & MethodDecorator => SetMetadata(GUEST_ACCESS_KEY, mode);
