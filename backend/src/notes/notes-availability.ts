import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';

/**
 * Workspace notes exist everywhere except the public demo, where they need
 * AI_ENABLED=true (which defaults to false there). See ADR 0018.
 */
export function notesAvailable(
  config: ConfigService<EnvironmentVariables, true>,
): boolean {
  return (
    config.get<string | undefined>('DEPLOYMENT_PROFILE') !== 'public-demo' ||
    config.get<boolean | undefined>('AI_ENABLED') === true
  );
}

/** Answers 404, as if the route did not exist, where notes are unavailable. */
@Injectable()
export class NotesAvailabilityGuard implements CanActivate {
  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  canActivate(): boolean {
    if (!notesAvailable(this.config)) throw new NotFoundException();
    return true;
  }
}
