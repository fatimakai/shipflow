import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { MembershipRole } from '../generated/prisma/enums';
import {
  AuthorizationService,
  GUEST_CAPABILITIES,
} from './authorization.service';
import { Capability } from './capability';

const expectedCapabilities: Record<MembershipRole, ReadonlySet<Capability>> = {
  [MembershipRole.OWNER]: new Set(Object.values(Capability)),
  [MembershipRole.ADMIN]: new Set([
    Capability.ORGANIZATION_READ,
    Capability.ORGANIZATION_UPDATE,
    Capability.ORGANIZATION_LEAVE,
    Capability.MEMBERSHIP_READ,
    Capability.MEMBERSHIP_CHANGE_ROLE,
    Capability.MEMBERSHIP_REMOVE,
    Capability.INVITATION_READ,
    Capability.INVITATION_CREATE,
    Capability.INVITATION_RESEND,
    Capability.INVITATION_REVOKE,
    Capability.NOTIFICATION_READ,
    Capability.NOTIFICATION_MANAGE,
    Capability.FILE_READ,
    Capability.FILE_UPLOAD,
    Capability.FILE_DELETE,
    Capability.AI_USE,
    Capability.NOTE_READ,
    Capability.NOTE_WRITE,
    Capability.NOTE_MANAGE,
  ]),
  [MembershipRole.MEMBER]: new Set([
    Capability.ORGANIZATION_READ,
    Capability.ORGANIZATION_LEAVE,
    Capability.MEMBERSHIP_READ,
    Capability.NOTIFICATION_READ,
    Capability.NOTIFICATION_MANAGE,
    Capability.FILE_READ,
    Capability.FILE_UPLOAD,
    Capability.FILE_DELETE,
    Capability.AI_USE,
    Capability.NOTE_READ,
    Capability.NOTE_WRITE,
  ]),
  [MembershipRole.VIEWER]: new Set([
    Capability.ORGANIZATION_READ,
    Capability.ORGANIZATION_LEAVE,
    Capability.MEMBERSHIP_READ,
    Capability.NOTIFICATION_READ,
    Capability.NOTIFICATION_MANAGE,
    Capability.FILE_READ,
    Capability.NOTE_READ,
  ]),
};

const matrixCases = Object.values(MembershipRole).flatMap((role) =>
  Object.values(Capability).map((capability) => ({
    role,
    capability,
    allowed: expectedCapabilities[role].has(capability),
  })),
);

describe('AuthorizationService', () => {
  const service = new AuthorizationService();

  it.each(matrixCases)(
    'maps $role and $capability to $allowed',
    ({ role, capability, allowed }) => {
      expect(service.hasCapability(role, capability)).toBe(allowed);

      if (allowed) {
        expect(() =>
          service.assertCapabilities(role, [capability]),
        ).not.toThrow();
      } else {
        expect(() => service.assertCapabilities(role, [capability])).toThrow(
          ForbiddenException,
        );
      }
    },
  );

  describe('read-only guest', () => {
    // The explicit list: changing the guest's reach must change this test.
    const expectedGuestCapabilities = [
      Capability.ORGANIZATION_READ,
      Capability.MEMBERSHIP_READ,
      Capability.NOTIFICATION_READ,
      Capability.BILLING_READ,
    ];

    it('has exactly the explicit capability set', () => {
      expect([...GUEST_CAPABILITIES].sort()).toEqual(
        [...expectedGuestCapabilities].sort(),
      );
    });

    it.each(Object.values(MembershipRole))(
      'applies the guest set instead of the %s role capabilities',
      (role) => {
        expect(service.capabilitiesFor(role, true).sort()).toEqual(
          [...expectedGuestCapabilities].sort(),
        );
      },
    );

    it.each(
      Object.values(Capability).filter(
        (capability) => !expectedGuestCapabilities.includes(capability),
      ),
    )('denies %s to a guest even on an Owner membership', (capability) => {
      expect(
        service.hasCapability(MembershipRole.OWNER, capability, true),
      ).toBe(false);
      expect(() =>
        service.assertCapabilities(MembershipRole.OWNER, [capability], true),
      ).toThrow(ForbiddenException);
    });

    it('never grants a write, file, invitation or AI capability', () => {
      const forbiddenSuffixes = [
        ':update',
        ':delete',
        ':create',
        ':manage',
        ':change-role',
        ':remove',
        ':resend',
        ':revoke',
        ':transfer',
        ':leave',
        ':upload',
        ':use',
        ':write',
      ];

      for (const capability of GUEST_CAPABILITIES) {
        expect(capability.startsWith('file:')).toBe(false);
        expect(capability.startsWith('invitation:')).toBe(false);
        expect(
          forbiddenSuffixes.some((suffix) => capability.endsWith(suffix)),
        ).toBe(false);
      }
    });

    it('leaves the Viewer role as it was', () => {
      expect(new Set(service.capabilitiesFor(MembershipRole.VIEWER))).toEqual(
        expectedCapabilities[MembershipRole.VIEWER],
      );
    });
  });

  it('returns a defensive capability list', () => {
    const capabilities = service.capabilitiesFor(MembershipRole.ADMIN);
    capabilities.length = 0;

    expect(service.capabilitiesFor(MembershipRole.ADMIN)).toHaveLength(
      expectedCapabilities[MembershipRole.ADMIN].size,
    );
  });

  it.each([
    [MembershipRole.OWNER, MembershipRole.ADMIN],
    [MembershipRole.OWNER, MembershipRole.MEMBER],
    [MembershipRole.OWNER, MembershipRole.VIEWER],
    [MembershipRole.ADMIN, MembershipRole.MEMBER],
    [MembershipRole.ADMIN, MembershipRole.VIEWER],
  ])('allows %s to assign %s', (actorRole, assignedRole) => {
    expect(() =>
      service.assertCanAssignMembershipRole(actorRole, assignedRole),
    ).not.toThrow();
  });

  it.each([
    [MembershipRole.OWNER, MembershipRole.OWNER],
    [MembershipRole.ADMIN, MembershipRole.OWNER],
    [MembershipRole.ADMIN, MembershipRole.ADMIN],
    [MembershipRole.MEMBER, MembershipRole.MEMBER],
    [MembershipRole.VIEWER, MembershipRole.VIEWER],
  ])('denies %s assigning %s', (actorRole, assignedRole) => {
    expect(() =>
      service.assertCanAssignMembershipRole(actorRole, assignedRole),
    ).toThrow(ForbiddenException);
  });

  it('allows Owners to manage Admins and Admins to manage ordinary members', () => {
    expect(() =>
      service.assertCanManageMembership(
        MembershipRole.OWNER,
        'owner-membership',
        'admin-membership',
        MembershipRole.ADMIN,
        Capability.MEMBERSHIP_CHANGE_ROLE,
      ),
    ).not.toThrow();
    expect(() =>
      service.assertCanManageMembership(
        MembershipRole.ADMIN,
        'admin-membership',
        'member-membership',
        MembershipRole.MEMBER,
        Capability.MEMBERSHIP_REMOVE,
      ),
    ).not.toThrow();
  });

  it('prevents Admin peer management and direct Owner changes', () => {
    expect(() =>
      service.assertCanManageMembership(
        MembershipRole.ADMIN,
        'admin-one',
        'admin-two',
        MembershipRole.ADMIN,
        Capability.MEMBERSHIP_REMOVE,
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      service.assertCanManageMembership(
        MembershipRole.OWNER,
        'owner-membership',
        'other-owner-membership',
        MembershipRole.OWNER,
        Capability.MEMBERSHIP_CHANGE_ROLE,
      ),
    ).toThrow(ConflictException);
  });

  it('requires the leave endpoint for self-removal', () => {
    expect(() =>
      service.assertCanManageMembership(
        MembershipRole.ADMIN,
        'same-membership',
        'same-membership',
        MembershipRole.ADMIN,
        Capability.MEMBERSHIP_REMOVE,
      ),
    ).toThrow(BadRequestException);
  });

  it('requires an Owner to transfer ownership before leaving', () => {
    expect(() =>
      service.assertCanLeaveOrganization(MembershipRole.OWNER),
    ).toThrow(ConflictException);
    expect(() =>
      service.assertCanLeaveOrganization(MembershipRole.ADMIN),
    ).not.toThrow();
  });
});
