import type { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';

/**
 * Guest sessions exist only in the public demo and only while the flag is on.
 * Everything that issues or accepts a guest token asks this one function, so a
 * single environment variable switches the feature off.
 */
export function isGuestAccessAvailable(
  config: ConfigService<EnvironmentVariables, true>,
): boolean {
  return (
    config.getOrThrow('DEPLOYMENT_PROFILE') === 'public-demo' &&
    config.getOrThrow<boolean>('DEMO_GUEST_ENABLED')
  );
}
