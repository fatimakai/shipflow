import type { TokenService } from '../../src/auth/token.service';
import type { PrismaService } from '../../src/database/prisma.service';
import { MembershipRole } from '../../src/generated/prisma/enums';

export interface TestMember {
  id: string;
  email: string;
  token: string;
}

export async function createMember(
  prisma: PrismaService,
  tokens: TokenService,
  email: string,
): Promise<TestMember> {
  const user = await prisma.user.create({
    data: { email, emailVerifiedAt: new Date() },
    select: { id: true, email: true },
  });
  return { ...user, token: await tokens.signAccessToken(user) };
}

/** Creates an organization directly, with the given memberships. */
export async function createWorkspace(
  prisma: PrismaService,
  slug: string,
  owner: TestMember,
  others: Array<[TestMember, MembershipRole]> = [],
): Promise<string> {
  const organization = await prisma.organization.create({
    data: {
      name: slug.slice(0, 120),
      slug: slug.slice(0, 63),
      ownerId: owner.id,
      memberships: {
        create: [
          { userId: owner.id, role: MembershipRole.OWNER },
          ...others.map(([member, role]) => ({ userId: member.id, role })),
        ],
      },
    },
    select: { id: true },
  });
  return organization.id;
}

/** Removes the organizations (notes and usage go with them), then the users. */
export async function removeWorkspaces(
  prisma: PrismaService,
  organizationIds: string[],
  members: TestMember[],
): Promise<void> {
  await prisma.organization.deleteMany({
    where: { id: { in: organizationIds } },
  });
  await prisma.user.deleteMany({
    where: { id: { in: members.map((member) => member.id) } },
  });
}
