import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Audit } from '../audit/audit-event.decorator';
import { AuditEvent } from '../audit/audit.constants';
import { AuditSeverity } from '../generated/prisma/enums';
import { AccessTokenGuard } from '../auth/access-token.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import {
  CurrentOrganizationContext,
  RequireOrganizationCapabilities,
} from '../authorization/authorization.decorators';
import type { OrganizationContext } from '../authorization/organization-context.service';
import { Capability } from '../authorization/capability';
import { API_VERSION } from '../common/http/api.constants';
import { ApiStandardErrors } from '../common/http/decorators/api-standard-errors.decorator';
import { ApiErrorResponseDto } from '../common/http/dto/api-error-response.dto';
import {
  CreateInvitationDto,
  CreateOrganizationDto,
  InvitationListQueryDto,
  PaginationQueryDto,
  TransferOwnershipDto,
  UpdateMembershipRoleDto,
  UpdateOrganizationDto,
} from './dto/organization-request.dto';
import {
  InvitationListResponseDto,
  InvitationResponseDto,
  MembershipListResponseDto,
  MembershipResponseDto,
  OrganizationListResponseDto,
  OrganizationMessageResponseDto,
  OrganizationResponseDto,
} from './dto/organization-response.dto';
import { OrganizationsService } from './organizations.service';
import { GuestAccess } from '../auth/guest-access.decorator';

@ApiTags('Organizations')
@ApiBearerAuth('access-token')
@ApiStandardErrors()
@ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
@ApiForbiddenResponse({ type: ApiErrorResponseDto })
@ApiNotFoundResponse({ type: ApiErrorResponseDto })
@UseGuards(AccessTokenGuard)
@Controller({ path: 'organizations', version: API_VERSION })
export class OrganizationsController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Post()
  @GuestAccess('deny')
  @Audit({
    eventType: AuditEvent.ORGANIZATION_CREATED,
    organization: { source: 'response', key: 'id' },
    target: { type: 'organization', source: 'response', key: 'id' },
  })
  @ApiOperation({ summary: 'Create an organization and Owner membership' })
  @ApiCreatedResponse({ type: OrganizationResponseDto })
  @ApiConflictResponse({ type: ApiErrorResponseDto })
  createOrganization(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateOrganizationDto,
  ): Promise<OrganizationResponseDto> {
    return this.organizationsService.createOrganization(user, dto);
  }

  @Get()
  @GuestAccess('allow')
  @ApiOperation({ summary: 'List organizations for the current user' })
  @ApiOkResponse({ type: OrganizationListResponseDto })
  listOrganizations(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PaginationQueryDto,
  ): Promise<OrganizationListResponseDto> {
    return this.organizationsService.listOrganizations(user, query);
  }

  @Get(':organizationId')
  @GuestAccess('allow')
  @RequireOrganizationCapabilities(Capability.ORGANIZATION_READ)
  @ApiOperation({ summary: 'Get an organization in the current user context' })
  @ApiOkResponse({ type: OrganizationResponseDto })
  getOrganization(
    @CurrentOrganizationContext() context: OrganizationContext,
    @CurrentUser() user: AuthenticatedUser,
  ): OrganizationResponseDto {
    return this.organizationsService.getOrganization(context, user.isGuest);
  }

  @Patch(':organizationId')
  @GuestAccess('deny')
  @Audit({
    eventType: AuditEvent.ORGANIZATION_UPDATED,
    organization: { source: 'param', key: 'organizationId' },
    target: { type: 'organization', source: 'param', key: 'organizationId' },
  })
  @RequireOrganizationCapabilities(Capability.ORGANIZATION_UPDATE)
  @ApiOperation({ summary: 'Update an organization name' })
  @ApiOkResponse({ type: OrganizationResponseDto })
  updateOrganization(
    @CurrentOrganizationContext() context: OrganizationContext,
    @Body() dto: UpdateOrganizationDto,
  ): Promise<OrganizationResponseDto> {
    return this.organizationsService.updateOrganization(context, dto);
  }

  @Delete(':organizationId')
  @GuestAccess('deny')
  @Audit({
    eventType: AuditEvent.ORGANIZATION_DELETED,
    severity: AuditSeverity.CRITICAL,
    organization: { source: 'param', key: 'organizationId' },
    target: { type: 'organization', source: 'param', key: 'organizationId' },
  })
  @RequireOrganizationCapabilities(Capability.ORGANIZATION_DELETE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Soft-delete an organization' })
  @ApiOkResponse({ type: OrganizationMessageResponseDto })
  deleteOrganization(
    @CurrentOrganizationContext() context: OrganizationContext,
  ): Promise<OrganizationMessageResponseDto> {
    return this.organizationsService.deleteOrganization(context);
  }

  @Post(':organizationId/invitations')
  @GuestAccess('deny')
  @Audit({
    eventType: AuditEvent.ORGANIZATION_INVITATION_CREATED,
    organization: { source: 'param', key: 'organizationId' },
    target: { type: 'invitation', source: 'response', key: 'id' },
  })
  @RequireOrganizationCapabilities(Capability.INVITATION_CREATE)
  @ApiOperation({ summary: 'Invite a user to an organization' })
  @ApiCreatedResponse({ type: InvitationResponseDto })
  @ApiConflictResponse({ type: ApiErrorResponseDto })
  createInvitation(
    @CurrentOrganizationContext() context: OrganizationContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateInvitationDto,
  ): Promise<InvitationResponseDto> {
    return this.organizationsService.createInvitation(context, user.id, dto);
  }

  @Get(':organizationId/invitations')
  @GuestAccess('deny')
  @RequireOrganizationCapabilities(Capability.INVITATION_READ)
  @ApiOperation({ summary: 'List organization invitations' })
  @ApiOkResponse({ type: InvitationListResponseDto })
  listInvitations(
    @CurrentOrganizationContext() context: OrganizationContext,
    @Query() query: InvitationListQueryDto,
  ): Promise<InvitationListResponseDto> {
    return this.organizationsService.listInvitations(context, query);
  }

  @Post(':organizationId/invitations/:invitationId/resend')
  @GuestAccess('deny')
  @Audit({
    eventType: AuditEvent.ORGANIZATION_INVITATION_RESENT,
    organization: { source: 'param', key: 'organizationId' },
    target: { type: 'invitation', source: 'param', key: 'invitationId' },
  })
  @RequireOrganizationCapabilities(Capability.INVITATION_RESEND)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate and resend an organization invitation' })
  @ApiOkResponse({ type: InvitationResponseDto })
  resendInvitation(
    @CurrentOrganizationContext() context: OrganizationContext,
    @Param('invitationId', ParseUUIDPipe) invitationId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<InvitationResponseDto> {
    return this.organizationsService.resendInvitation(
      context,
      invitationId,
      user.id,
    );
  }

  @Delete(':organizationId/invitations/:invitationId')
  @GuestAccess('deny')
  @Audit({
    eventType: AuditEvent.ORGANIZATION_INVITATION_REVOKED,
    organization: { source: 'param', key: 'organizationId' },
    target: { type: 'invitation', source: 'param', key: 'invitationId' },
  })
  @RequireOrganizationCapabilities(Capability.INVITATION_REVOKE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke a pending organization invitation' })
  @ApiOkResponse({ type: OrganizationMessageResponseDto })
  revokeInvitation(
    @CurrentOrganizationContext() context: OrganizationContext,
    @Param('invitationId', ParseUUIDPipe) invitationId: string,
  ): Promise<OrganizationMessageResponseDto> {
    return this.organizationsService.revokeInvitation(context, invitationId);
  }

  @Get(':organizationId/members')
  @GuestAccess('allow')
  @RequireOrganizationCapabilities(Capability.MEMBERSHIP_READ)
  @ApiOperation({ summary: 'List organization members' })
  @ApiOkResponse({ type: MembershipListResponseDto })
  listMembers(
    @CurrentOrganizationContext() context: OrganizationContext,
    @Query() query: PaginationQueryDto,
  ): Promise<MembershipListResponseDto> {
    return this.organizationsService.listMembers(context, query);
  }

  @Patch(':organizationId/members/:membershipId')
  @GuestAccess('deny')
  @Audit({
    eventType: AuditEvent.ORGANIZATION_MEMBER_ROLE_CHANGED,
    severity: AuditSeverity.WARNING,
    organization: { source: 'param', key: 'organizationId' },
    target: { type: 'membership', source: 'param', key: 'membershipId' },
  })
  @RequireOrganizationCapabilities(Capability.MEMBERSHIP_CHANGE_ROLE)
  @ApiOperation({ summary: 'Update an organization member role' })
  @ApiOkResponse({ type: MembershipResponseDto })
  updateMemberRole(
    @CurrentOrganizationContext() context: OrganizationContext,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
    @Body() dto: UpdateMembershipRoleDto,
  ): Promise<MembershipResponseDto> {
    return this.organizationsService.updateMemberRole(
      context,
      membershipId,
      dto,
    );
  }

  @Delete(':organizationId/members/:membershipId')
  @GuestAccess('deny')
  @Audit({
    eventType: AuditEvent.ORGANIZATION_MEMBER_REMOVED,
    severity: AuditSeverity.WARNING,
    organization: { source: 'param', key: 'organizationId' },
    target: { type: 'membership', source: 'param', key: 'membershipId' },
  })
  @RequireOrganizationCapabilities(Capability.MEMBERSHIP_REMOVE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove a member from an organization' })
  @ApiOkResponse({ type: OrganizationMessageResponseDto })
  removeMember(
    @CurrentOrganizationContext() context: OrganizationContext,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
  ): Promise<OrganizationMessageResponseDto> {
    return this.organizationsService.removeMember(context, membershipId);
  }

  @Post(':organizationId/leave')
  @GuestAccess('deny')
  @Audit({
    eventType: AuditEvent.ORGANIZATION_MEMBER_LEFT,
    organization: { source: 'param', key: 'organizationId' },
    target: { type: 'user', source: 'request-user' },
  })
  @RequireOrganizationCapabilities(Capability.ORGANIZATION_LEAVE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Leave an organization' })
  @ApiOkResponse({ type: OrganizationMessageResponseDto })
  leaveOrganization(
    @CurrentOrganizationContext() context: OrganizationContext,
  ): Promise<OrganizationMessageResponseDto> {
    return this.organizationsService.leaveOrganization(context);
  }

  @Post(':organizationId/ownership-transfer')
  @GuestAccess('deny')
  @Audit({
    eventType: AuditEvent.ORGANIZATION_OWNERSHIP_TRANSFERRED,
    severity: AuditSeverity.CRITICAL,
    organization: { source: 'param', key: 'organizationId' },
    target: { type: 'organization', source: 'param', key: 'organizationId' },
  })
  @RequireOrganizationCapabilities(Capability.OWNERSHIP_TRANSFER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Transfer organization ownership to a member' })
  @ApiOkResponse({ type: OrganizationResponseDto })
  transferOwnership(
    @CurrentOrganizationContext() context: OrganizationContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: TransferOwnershipDto,
  ): Promise<OrganizationResponseDto> {
    return this.organizationsService.transferOwnership(context, user.id, dto);
  }
}
