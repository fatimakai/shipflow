import {
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { minutes, Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { API_VERSION } from '../common/http/api.constants';
import { ApiStandardErrors } from '../common/http/decorators/api-standard-errors.decorator';
import { ApiErrorResponseDto } from '../common/http/dto/api-error-response.dto';
import {
  AuthResponseDto,
  GuestAvailabilityResponseDto,
} from './dto/auth-response.dto';
import { GuestAccess } from './guest-access.decorator';
import { GuestService } from './guest.service';

@ApiTags('Authentication')
@ApiStandardErrors()
@GuestAccess('public')
@Controller({ path: 'auth/guest', version: API_VERSION })
export class GuestController {
  constructor(private readonly guestService: GuestService) {}

  @Get()
  @Throttle({ default: { limit: 30, ttl: minutes(1) } })
  @ApiOperation({
    summary: 'Tell the sign-in page whether the read-only guest demo is on',
  })
  @ApiOkResponse({ type: GuestAvailabilityResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorResponseDto })
  getAvailability(): GuestAvailabilityResponseDto {
    return this.guestService.availability();
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: minutes(1) } })
  @ApiOperation({
    summary:
      'Start a read-only demo guest session (public demo only, no refresh token)',
  })
  @ApiOkResponse({ type: AuthResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorResponseDto })
  startSession(@Req() request: Request): Promise<AuthResponseDto> {
    this.guestService.assertAvailable();

    // The response is not cookie-bound, but another site must not be able to
    // spend the daily limit through its visitors' browsers.
    if (request.get('sec-fetch-site')?.toLowerCase() === 'cross-site') {
      throw new ForbiddenException('Guest sessions start from the demo site');
    }

    return this.guestService.startSession();
  }
}
