import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { AuditEvent } from '../audit/audit.constants';
import { AuditService } from '../audit/audit.service';
import type { RequestWithId } from '../common/http/request-id.middleware';
import {
  AuditOutcome,
  AuditSeverity,
  UserStatus,
} from '../generated/prisma/enums';
import type { EnvironmentVariables } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest } from './auth.types';
import {
  GUEST_ACCESS_KEY,
  type GuestAccessMode,
} from './guest-access.decorator';
import { isGuestAccessAvailable } from './guest-availability';
import { DEMO_GUEST_EMAIL } from './guest.constants';
import { TokenService } from './token.service';

@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    private readonly tokenService: TokenService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly reflector: Reflector,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<Request & RequestWithId>();
    let candidateUserId: string | undefined;
    // Set only for a denial of a token whose signature and expiry were
    // verified as a guest token. Those are expected, anonymous-visitor
    // traffic, so they are not written to the audit log: a guest repeating a
    // denied request must not turn into database writes. Invalid, expired or
    // forged tokens never set it and are still audited.
    let quietDenial = false;

    try {
      const [scheme, token] = request.headers.authorization?.split(' ') ?? [];

      if (scheme !== 'Bearer' || !token) {
        throw new UnauthorizedException('A bearer access token is required');
      }

      const payload = await this.tokenService.verifyAccessToken(token);
      candidateUserId = payload.sub;
      const isGuest = payload.guest === true;

      if (isGuest) {
        quietDenial = true;

        if (!isGuestAccessAvailable(this.config)) {
          throw new UnauthorizedException('Guest sessions are unavailable');
        }

        const mode = this.reflector.getAllAndOverride<GuestAccessMode>(
          GUEST_ACCESS_KEY,
          [context.getHandler(), context.getClass()],
        );

        if (mode !== 'allow') {
          throw new ForbiddenException(
            'This action is unavailable in the read-only guest demo',
          );
        }

        quietDenial = false;
      }

      const user = await this.prisma.user.findFirst({
        where: {
          id: payload.sub,
          status: UserStatus.ACTIVE,
          deletedAt: null,
        },
        select: {
          id: true,
          email: true,
          displayName: true,
          avatarUrl: true,
          emailVerifiedAt: true,
        },
      });

      if (!user) {
        throw new UnauthorizedException(
          'The authenticated user is unavailable',
        );
      }

      if (isGuest && user.email !== DEMO_GUEST_EMAIL) {
        throw new UnauthorizedException('Invalid guest access token');
      }

      (request as AuthenticatedRequest).user = {
        isGuest,
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        emailVerified: user.emailVerifiedAt !== null,
      };

      return true;
    } catch (error) {
      if (quietDenial) {
        throw error;
      }

      const statusCode =
        error instanceof HttpException ? error.getStatus() : 401;
      await this.audit.recordSafely({
        eventType: AuditEvent.AUTH_ACCESS_TOKEN_REJECTED,
        outcome: AuditOutcome.FAILURE,
        severity: AuditSeverity.WARNING,
        actorUserId: candidateUserId,
        reasonCode: `http.${statusCode}`,
        requestId: request.requestId,
        ipAddress: request.ip ?? request.socket.remoteAddress,
        userAgent: request.get('user-agent'),
        metadata: {
          httpMethod: request.method,
          httpPath: request.path,
          statusCode,
        },
      });
      throw error;
    }
  }
}
