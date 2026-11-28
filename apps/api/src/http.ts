import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  prisma,
  sha256,
  env,
  resolveActiveOrg,
  ForbiddenError,
} from '@grid/core';
import type { Role } from '@grid/shared';

export const SESSION_COOKIE = 'mg_session';
export const ORG_COOKIE = 'mg_org';
export const SESSION_TTL_MS = 7 * 86_400_000;

export class ApiError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code = 'ERROR',
    public details?: unknown,
  ) {
    super(message);
  }
}

export type AuthedUser = {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  emailVerifiedAt: Date | null;
};

export async function getAuth(req: FastifyRequest): Promise<AuthedUser> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) throw new ApiError(401, 'Sign in to continue', 'UNAUTHENTICATED');
  const session = await prisma.session.findUnique({
    where: { tokenHash: sha256(token) },
    include: { user: true },
  });
  if (!session || session.expiresAt < new Date()) {
    throw new ApiError(401, 'Your session has expired', 'UNAUTHENTICATED');
  }
  if (session.user.suspendedAt) throw new ApiError(403, 'This account is suspended', 'SUSPENDED');
  return {
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
    isAdmin: session.user.isAdmin,
    emailVerifiedAt: session.user.emailVerifiedAt,
  };
}

export async function getAdmin(req: FastifyRequest) {
  const user = await getAuth(req);
  if (!user.isAdmin) throw new ApiError(403, 'Platform administrator access required', 'FORBIDDEN');
  return user;
}

/** Resolve the active workspace and assert the caller's membership + role. */
export async function requireOrg(req: FastifyRequest, minimum: Role = 'VIEWER') {
  const user = await getAuth(req);
  const requested = (req.headers['x-org-id'] as string | undefined) ?? req.cookies?.[ORG_COOKIE] ?? null;
  const active = await resolveActiveOrg(user.id, requested);
  if (!active) throw new ApiError(403, 'Create a workspace to continue', 'NO_ORG');
  if (minimum !== 'VIEWER' && !hasRole(active.role, minimum)) {
    throw new ApiError(403, `Your role (${active.role}) cannot perform this action`, 'FORBIDDEN');
  }
  return {
    user,
    orgId: active.orgId,
    role: active.role,
    org: active.org,
    memberships: active.memberships,
  };
}

export function hasRole(role: string, minimum: Role): boolean {
  const rank: Record<string, number> = { VIEWER: 1, MEMBER: 2, ADMIN: 3, OWNER: 4 };
  return (rank[role] ?? 0) >= (rank[minimum] ?? 99);
}

export async function createSession(req: FastifyRequest, reply: FastifyReply, userId: string) {
  const token = (await import('node:crypto')).randomBytes(32).toString('base64url');
  await prisma.session.create({
    data: {
      tokenHash: sha256(token),
      userId,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      ip: req.ip,
      userAgent: (req.headers['user-agent'] ?? '').slice(0, 300),
    },
  });
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.cookieSecure,
    path: '/',
    maxAge: SESSION_TTL_MS / 1000,
  });
  await prisma.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
  return token;
}

export function parseBody<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ApiError(422, 'Please check the submitted values', 'VALIDATION_FAILED', result.error.flatten());
  }
  return result.data;
}

export function pageParams(req: FastifyRequest) {
  const query = req.query as Record<string, string | undefined>;
  const page = Math.max(1, Number(query.page ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize ?? 20) || 20));
  return { page, pageSize, query };
}

export function ok(reply: FastifyReply, data: unknown, status = 200) {
  return reply.code(status).send(data);
}

export function requestOrigin(req: FastifyRequest) {
  return req.headers.origin ?? null;
}

/** Basic CSRF defence: state-changing requests with a foreign Origin are rejected. */
export function assertSameOrigin(req: FastifyRequest) {
  if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) return;
  const origin = req.headers.origin;
  if (!origin) return; // same-origin fetch from some clients omits Origin; cookie is SameSite=Lax
  const allowed = new Set([env.webOrigin, env.appUrl, env.apiUrl]);
  if (!allowed.has(origin)) throw new ApiError(403, 'Cross-origin request rejected', 'CSRF');
}

export { ForbiddenError };
