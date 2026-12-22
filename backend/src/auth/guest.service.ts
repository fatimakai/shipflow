import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';
import { UserStatus } from '../generated/prisma/enums';
import type {
  AuthResponseDto,
  GuestAvailabilityResponseDto,
} from './dto/auth-response.dto';
import { isGuestAccessAvailable } from './guest-availability';
import { DEMO_GUEST_EMAIL } from './guest.constants';
import { TokenService } from './token.service';

/**
 * Issues short-lived, read-only demo guest tokens.
 *
 * A guest session writes nothing: there is no refresh token, no Session row, no
 * lastLoginAt update and no audit row. The one database access is a single
 * read of the seeded guest user. The daily limit lives in memory, so it costs
 * no writes either; it therefore starts again from zero whenever the service
 * restarts, which on Render's free plan happens after every idle period.
 */
@Injectable()
export class GuestService {
  private readonly logger = new Logger(GuestService.name);
  private day = '';
  private sessionsToday = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  /** Answers 404 unless guest sessions are switched on in the public demo. */
  assertAvailable(): void {
    if (!isGuestAccessAvailable(this.config)) {
      throw new NotFoundException();
    }
  }

  availability(): GuestAvailabilityResponseDto {
    this.assertAvailable();
    return { enabled: true };
  }

  async startSession(): Promise<AuthResponseDto> {
    this.assertAvailable();
    const release = this.reserveSession();

    try {
      const user = await this.prisma.user.findFirst({
        where: {
          email: DEMO_GUEST_EMAIL,
          status: UserStatus.ACTIVE,
          deletedAt: null,
        },
        select: { id: true, email: true, displayName: true, avatarUrl: true },
      });

      if (!user) {
        throw new ServiceUnavailableException('The guest demo is not ready');
      }

      const expiresIn = this.config.getOrThrow<number>(
        'DEMO_GUEST_TOKEN_TTL_SECONDS',
      );
      const accessToken = await this.tokens.signGuestAccessToken(
        user,
        expiresIn,
      );

      this.logger.log({
        event: 'guest.session.issued',
        sessionsToday: this.sessionsToday,
        dailyLimit: this.config.getOrThrow<number>(
          'DEMO_GUEST_DAILY_SESSION_LIMIT',
        ),
      });

      return {
        accessToken,
        tokenType: 'Bearer',
        expiresIn,
        user: {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          avatarUrl: user.avatarUrl,
          emailVerified: true,
          isGuest: true,
        },
      };
    } catch (error) {
      release();
      throw error;
    }
  }

  /** Takes one of today's sessions, or answers 429. Returns an undo. */
  private reserveSession(): () => void {
    const today = new Date().toISOString().slice(0, 10);

    if (today !== this.day) {
      this.day = today;
      this.sessionsToday = 0;
    }

    const limit = this.config.getOrThrow<number>(
      'DEMO_GUEST_DAILY_SESSION_LIMIT',
    );

    if (this.sessionsToday >= limit) {
      throw new HttpException(
        'The guest demo has reached its daily limit. Try again tomorrow, or sign in with Google or GitHub.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    this.sessionsToday += 1;

    return () => {
      if (this.day === today && this.sessionsToday > 0) {
        this.sessionsToday -= 1;
      }
    };
  }
}
