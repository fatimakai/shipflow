import { SetMetadata } from '@nestjs/common';

export const SKIP_REQUEST_TIMEOUT = 'shipflow:skip-request-timeout';

/**
 * Exempts a long-lived streaming handler from the global request timeout. The
 * handler must enforce its own deadline.
 */
export const SkipRequestTimeout = () => SetMetadata(SKIP_REQUEST_TIMEOUT, true);
