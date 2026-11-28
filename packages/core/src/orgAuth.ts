import { ROLE_VALUES, type Role } from '@grid/shared';
import { prisma } from './db.js';

export class ForbiddenError extends Error {
  statusCode = 403;
  constructor(message = 'You do not have permission to do that') {
    super(message);
  }
}

const RANK: Record<Role, number> = { VIEWER: 1, MEMBER: 2, ADMIN: 3, OWNER: 4 };

export function roleAtLeast(role: string, minimum: Role): boolean {
  const rank = RANK[role as Role] ?? 0;
  return rank >= RANK[minimum];
}

export type OrgContext = {
  orgId: string;
  userId: string;
  role: Role;
  org: { id: string; name: string; slug: string; planSlug: string; scoringWeights: string; icpDescription: string; offerDescription: string; defaultCountry: string };
};

/**
 * Authoritative org access check. Every org-scoped query must go through this;
 * frontend route guards are never treated as authorization.
 */
export async function requireOrgAccess(userId: string, orgId: string, minimum: Role = 'VIEWER'): Promise<OrgContext> {
  if (!ROLE_VALUES.includes(minimum)) throw new ForbiddenError('Invalid role requirement');
  const membership = await prisma.membership.findUnique({
    where: { orgId_userId: { orgId, userId } },
    include: { org: true },
  });
  if (!membership) throw new ForbiddenError('No access to this workspace');
  if (membership.org.suspendedAt) throw new ForbiddenError('This workspace is suspended');
  if (!roleAtLeast(membership.role, minimum)) throw new ForbiddenError('Your role cannot perform this action');
  return {
    orgId,
    userId,
    role: membership.role as Role,
    org: {
      id: membership.org.id,
      name: membership.org.name,
      slug: membership.org.slug,
      planSlug: membership.org.planSlug,
      scoringWeights: membership.org.scoringWeights,
      icpDescription: membership.org.icpDescription,
      offerDescription: membership.org.offerDescription,
      defaultCountry: membership.org.defaultCountry,
    },
  };
}

export async function resolveActiveOrg(userId: string, requestedOrgId?: string | null) {
  const memberships = await prisma.membership.findMany({
    where: { userId },
    include: { org: true },
    orderBy: { createdAt: 'asc' },
  });
  if (memberships.length === 0) return null;
  const chosen =
    (requestedOrgId && memberships.find((m) => m.orgId === requestedOrgId)) || memberships[0];
  return {
    orgId: chosen.orgId,
    role: chosen.role as Role,
    org: chosen.org,
    memberships: memberships.map((m) => ({
      orgId: m.orgId,
      role: m.role,
      name: m.org.name,
      slug: m.org.slug,
      planSlug: m.org.planSlug,
    })),
  };
}

export async function assertBusinessInOrg(orgId: string, businessId: string) {
  const saved = await prisma.savedLead.findUnique({
    where: { orgId_businessId: { orgId, businessId } },
  });
  return saved;
}
