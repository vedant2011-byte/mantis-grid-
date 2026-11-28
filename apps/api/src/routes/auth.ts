import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  authLoginSchema,
  authRegisterSchema,
  inviteSchema,
} from '@grid/shared';
import {
  prisma,
  hashPassword,
  verifyPassword,
  sha256,
  randomToken,
  env,
  writeAudit,
  bootstrapOrganization,
  grantCredits,
} from '@grid/core';
import {
  ApiError,
  ORG_COOKIE,
  SESSION_COOKIE,
  createSession,
  getAuth,
  ok,
  parseBody,
  requireOrg,
} from '../http.js';

const EMAIL_TOKEN_TTL = 24 * 60 * 60 * 1000;

async function issueToken(userId: string, type: 'EMAIL_VERIFY' | 'PASSWORD_RESET') {
  const token = randomToken(32);
  await prisma.verificationToken.create({
    data: { tokenHash: sha256(token), userId, type, expiresAt: new Date(Date.now() + EMAIL_TOKEN_TTL) },
  });
  return token;
}

async function sendTransactionalEmail(to: string, subject: string, html: string) {
  if (!env.resendApiKey) return { status: 'NOT_CONFIGURED' as const };
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.resendApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.emailFrom, to: [to], subject, html }),
      signal: AbortSignal.timeout(12_000),
    });
    return { status: response.ok ? ('SENT' as const) : ('FAILED' as const) };
  } catch {
    return { status: 'FAILED' as const };
  }
}

export async function authRoutes(app: FastifyInstance) {
  app.post('/api/auth/register', async (req, reply) => {
    const body = parseBody(authRegisterSchema, req.body);
    const email = body.email.toLowerCase();
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) throw new ApiError(409, 'An account with that email already exists', 'EMAIL_TAKEN');

    const passwordHash = await hashPassword(body.password);
    const user = await prisma.user.create({
      data: { email, name: body.name, passwordHash },
    });

    let orgId: string;
    if (body.inviteToken) {
      const invitation = await prisma.invitation.findUnique({ where: { tokenHash: sha256(body.inviteToken) } });
      if (!invitation || invitation.acceptedAt || invitation.expiresAt < new Date() || invitation.email.toLowerCase() !== email) {
        throw new ApiError(400, 'That invitation is invalid or expired', 'INVITE_INVALID');
      }
      await prisma.membership.create({ data: { orgId: invitation.orgId, userId: user.id, role: invitation.role } });
      await prisma.invitation.update({ where: { id: invitation.id }, data: { acceptedAt: new Date() } });
      orgId = invitation.orgId;
    } else {
      const org = await bootstrapOrganization({ name: body.organizationName, ownerUserId: user.id });
      orgId = org.id;
    }

    const verifyToken = await issueToken(user.id, 'EMAIL_VERIFY');
    const verifyUrl = `${env.appUrl}/verify-email?token=${verifyToken}`;
    const mail = await sendTransactionalEmail(
      email,
      'Verify your Mantis Grid email',
      `<p>Welcome to Mantis Grid. Confirm your email to finish setup.</p><p><a href="${verifyUrl}">Verify email</a></p><p>This link expires in 24 hours.</p>`,
    );

    await createSession(req, reply, user.id);
    reply.setCookie(ORG_COOKIE, orgId, { httpOnly: false, sameSite: 'lax', secure: env.cookieSecure, path: '/', maxAge: SESSION_COOKIE ? 7 * 86400 : 86400 });
    await writeAudit({ orgId, userId: user.id, action: 'USER_REGISTERED', entity: 'user', entityId: user.id, ip: req.ip });

    return ok(reply, {
      user: { id: user.id, email: user.email, name: user.name, isAdmin: user.isAdmin, emailVerifiedAt: user.emailVerifiedAt },
      orgId,
      emailDelivery: mail.status,
      verification: env.devExposeTokens ? { url: verifyUrl, token: verifyToken } : { url: null, token: null },
    }, 201);
  });

  app.post('/api/auth/login', { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = parseBody(authLoginSchema, req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email.toLowerCase() } });
    const genericError = new ApiError(401, 'Email or password is incorrect', 'BAD_CREDENTIALS');
    if (!user) throw genericError;
    const valid = await verifyPassword(body.password, user.passwordHash);
    if (!valid) {
      await writeAudit({ userId: user.id, action: 'LOGIN_FAILED', entity: 'user', entityId: user.id, ip: req.ip });
      throw genericError;
    }
    if (user.suspendedAt) throw new ApiError(403, 'This account is suspended. Contact support.', 'SUSPENDED');

    await createSession(req, reply, user.id);
    const membership = await prisma.membership.findFirst({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } });
    if (membership) {
      reply.setCookie(ORG_COOKIE, membership.orgId, { httpOnly: false, sameSite: 'lax', secure: env.cookieSecure, path: '/', maxAge: 7 * 86400 });
    }
    await writeAudit({ orgId: membership?.orgId, userId: user.id, action: 'LOGIN', entity: 'user', entityId: user.id, ip: req.ip });
    return ok(reply, {
      user: { id: user.id, email: user.email, name: user.name, isAdmin: user.isAdmin, emailVerifiedAt: user.emailVerifiedAt },
      orgId: membership?.orgId ?? null,
    });
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies?.[SESSION_COOKIE];
    if (token) await prisma.session.deleteMany({ where: { tokenHash: sha256(token) } });
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    reply.clearCookie(ORG_COOKIE, { path: '/' });
    return ok(reply, { signedOut: true });
  });

  app.get('/api/auth/me', async (req, reply) => {
    const user = await getAuth(req);
    const memberships = await prisma.membership.findMany({
      where: { userId: user.id },
      include: { org: true },
      orderBy: { createdAt: 'asc' },
    });
    const requested = (req.headers['x-org-id'] as string | undefined) ?? req.cookies?.[ORG_COOKIE];
    const active = memberships.find((m) => m.orgId === requested) ?? memberships[0];
    const account = active ? await prisma.creditAccount.findUnique({ where: { orgId: active.orgId } }) : null;
    return ok(reply, {
      user,
      activeOrgId: active?.orgId ?? null,
      role: active?.role ?? null,
      credits: account?.balance ?? 0,
      organizations: memberships.map((m) => ({
        id: m.orgId,
        name: m.org.name,
        slug: m.org.slug,
        role: m.role,
        planSlug: m.org.planSlug,
        suspended: !!m.org.suspendedAt,
      })),
      needsEmailVerification: !user.emailVerifiedAt,
    });
  });

  app.post('/api/auth/verify-email', async (req, reply) => {
    const token = String((req.body as { token?: string })?.token ?? '');
    if (!token) throw new ApiError(422, 'Verification token missing');
    const record = await prisma.verificationToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!record || record.type !== 'EMAIL_VERIFY' || record.usedAt || record.expiresAt < new Date()) {
      throw new ApiError(400, 'That verification link is invalid or expired', 'TOKEN_INVALID');
    }
    await prisma.$transaction([
      prisma.verificationToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
      prisma.user.update({ where: { id: record.userId }, data: { emailVerifiedAt: new Date() } }),
    ]);
    return ok(reply, { verified: true });
  });

  app.post('/api/auth/resend-verification', async (req, reply) => {
    const user = await getAuth(req);
    if (user.emailVerifiedAt) return ok(reply, { alreadyVerified: true });
    const token = await issueToken(user.id, 'EMAIL_VERIFY');
    const url = `${env.appUrl}/verify-email?token=${token}`;
    const mail = await sendTransactionalEmail(user.email, 'Verify your Mantis Grid email', `<p><a href="${url}">Verify email</a></p>`);
    return ok(reply, { delivery: mail.status, verification: env.devExposeTokens ? { url, token } : null });
  });

  app.post('/api/auth/forgot-password', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req, reply) => {
    const email = String((req.body as { email?: string })?.email ?? '').toLowerCase();
    const user = await prisma.user.findUnique({ where: { email } });
    let devToken: string | null = null;
    if (user) {
      const token = await issueToken(user.id, 'PASSWORD_RESET');
      const url = `${env.appUrl}/reset-password?token=${token}`;
      await sendTransactionalEmail(email, 'Reset your Mantis Grid password', `<p><a href="${url}">Choose a new password</a></p><p>This link expires in 24 hours.</p>`);
      if (env.devExposeTokens) devToken = token;
    }
    // Uniform response prevents account enumeration.
    return ok(reply, { sent: true, devToken });
  });

  app.post('/api/auth/reset-password', async (req, reply) => {
    const { token, password } = (req.body ?? {}) as { token?: string; password?: string };
    if (!token || !password || password.length < 10) throw new ApiError(422, 'A token and a password of at least 10 characters are required');
    const record = await prisma.verificationToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!record || record.type !== 'PASSWORD_RESET' || record.usedAt || record.expiresAt < new Date()) {
      throw new ApiError(400, 'That reset link is invalid or expired', 'TOKEN_INVALID');
    }
    const passwordHash = await hashPassword(password);
    await prisma.$transaction([
      prisma.user.update({ where: { id: record.userId }, data: { passwordHash } }),
      prisma.verificationToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
      prisma.session.deleteMany({ where: { userId: record.userId } }),
    ]);
    await writeAudit({ userId: record.userId, action: 'PASSWORD_RESET', entity: 'user', entityId: record.userId, ip: req.ip });
    return ok(reply, { reset: true });
  });

  app.get('/api/auth/invite/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const invitation = await prisma.invitation.findUnique({ where: { tokenHash: sha256(token) }, include: { org: true } });
    if (!invitation || invitation.acceptedAt || invitation.expiresAt < new Date()) {
      throw new ApiError(404, 'Invitation not found or expired');
    }
    return ok(reply, { email: invitation.email, role: invitation.role, organization: invitation.org.name });
  });

  app.get('/api/orgs', async (req, reply) => {
    const ctx = await requireOrg(req);
    return ok(reply, { organizations: ctx.memberships, activeOrgId: ctx.orgId, role: ctx.role });
  });

  app.post('/api/orgs', async (req, reply) => {
    const user = await getAuth(req);
    const name = String((req.body as { name?: string })?.name ?? '').trim();
    if (name.length < 2) throw new ApiError(422, 'Workspace name is too short');
    const org = await bootstrapOrganization({ name, ownerUserId: user.id });
    reply.setCookie(ORG_COOKIE, org.id, { httpOnly: false, sameSite: 'lax', secure: env.cookieSecure, path: '/', maxAge: 7 * 86400 });
    return ok(reply, { id: org.id, name: org.name, slug: org.slug }, 201);
  });

  app.post('/api/orgs/switch', async (req, reply) => {
    const user = await getAuth(req);
    const orgId = String((req.body as { orgId?: string })?.orgId ?? '');
    const membership = await prisma.membership.findUnique({ where: { orgId_userId: { orgId, userId: user.id } } });
    if (!membership) throw new ApiError(403, 'You are not a member of that workspace');
    reply.setCookie(ORG_COOKIE, orgId, { httpOnly: false, sameSite: 'lax', secure: env.cookieSecure, path: '/', maxAge: 7 * 86400 });
    return ok(reply, { orgId });
  });

  app.get('/api/orgs/members', async (req, reply) => {
    const ctx = await requireOrg(req);
    const [members, invites] = await Promise.all([
      prisma.membership.findMany({ where: { orgId: ctx.orgId }, include: { user: { select: { id: true, name: true, email: true, lastLoginAt: true } } }, orderBy: { createdAt: 'asc' } }),
      prisma.invitation.findMany({ where: { orgId: ctx.orgId, acceptedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } }),
    ]);
    return ok(reply, {
      members: members.map((m) => ({ id: m.id, userId: m.userId, name: m.user.name, email: m.user.email, role: m.role, lastLoginAt: m.user.lastLoginAt, joinedAt: m.createdAt })),
      invitations: invites.map((i) => ({ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt })),
      role: ctx.role,
    });
  });

  app.post('/api/orgs/invites', async (req, reply) => {
    const ctx = await requireOrg(req, 'ADMIN');
    const body = parseBody(inviteSchema, req.body);
    const token = randomToken(24);
    const invitation = await prisma.invitation.create({
      data: {
        orgId: ctx.orgId,
        email: body.email.toLowerCase(),
        role: body.role,
        tokenHash: sha256(token),
        invitedBy: ctx.user.id,
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
      },
    });
    const url = `${env.appUrl}/register?invite=${token}&email=${encodeURIComponent(body.email)}`;
    const mail = await sendTransactionalEmail(body.email, `You are invited to ${ctx.org.name} on Mantis Grid`, `<p>${ctx.user.name} invited you to ${ctx.org.name}.</p><p><a href="${url}">Accept invitation</a></p>`);
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'INVITE_SENT', entity: 'invitation', entityId: invitation.id, meta: { email: body.email, role: body.role } });
    return ok(reply, { id: invitation.id, delivery: mail.status, inviteUrl: env.devExposeTokens ? url : null }, 201);
  });

  app.patch('/api/orgs/members/:id', async (req, reply) => {
    const ctx = await requireOrg(req, 'OWNER');
    const { id } = req.params as { id: string };
    const role = String((req.body as { role?: string })?.role ?? '');
    if (!['ADMIN', 'MEMBER', 'VIEWER'].includes(role)) throw new ApiError(422, 'Invalid role');
    const membership = await prisma.membership.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!membership) throw new ApiError(404, 'Member not found');
    if (membership.role === 'OWNER') throw new ApiError(400, 'The owner role cannot be reassigned');
    const updated = await prisma.membership.update({ where: { id }, data: { role } });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'ROLE_CHANGED', entity: 'membership', entityId: id, meta: { from: membership.role, to: role } });
    return ok(reply, { id: updated.id, role: updated.role });
  });

  app.delete('/api/orgs/members/:id', async (req, reply) => {
    const ctx = await requireOrg(req, 'ADMIN');
    const { id } = req.params as { id: string };
    const membership = await prisma.membership.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!membership) throw new ApiError(404, 'Member not found');
    if (membership.role === 'OWNER') throw new ApiError(400, 'The workspace owner cannot be removed');
    await prisma.membership.delete({ where: { id } });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'MEMBER_REMOVED', entity: 'membership', entityId: id });
    return ok(reply, { removed: true });
  });

  app.get('/api/orgs/settings', async (req, reply) => {
    const ctx = await requireOrg(req);
    const org = await prisma.organization.findUnique({ where: { id: ctx.orgId } });
    if (!org) throw new ApiError(404, 'Workspace not found');
    return ok(reply, {
      id: org.id,
      name: org.name,
      slug: org.slug,
      planSlug: org.planSlug,
      icpDescription: org.icpDescription,
      offerDescription: org.offerDescription,
      defaultCountry: org.defaultCountry,
      scoringWeights: JSON.parse(org.scoringWeights),
      role: ctx.role,
    });
  });

  app.patch('/api/orgs', async (req, reply) => {
    const ctx = await requireOrg(req, 'ADMIN');
    const { orgSettingsSchema } = await import('@grid/shared');
    const body = parseBody(orgSettingsSchema, req.body);
    const org = await prisma.organization.update({
      where: { id: ctx.orgId },
      data: {
        ...(body.name ? { name: body.name } : {}),
        ...(body.scoringWeights ? { scoringWeights: JSON.stringify(body.scoringWeights) } : {}),
        ...(body.icpDescription !== undefined ? { icpDescription: body.icpDescription } : {}),
        ...(body.offerDescription !== undefined ? { offerDescription: body.offerDescription } : {}),
        ...(body.defaultCountry ? { defaultCountry: body.defaultCountry } : {}),
      },
    });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'ORG_UPDATED', entity: 'organization', entityId: org.id });
    return ok(reply, { name: org.name, icpDescription: org.icpDescription, offerDescription: org.offerDescription, scoringWeights: JSON.parse(org.scoringWeights) });
  });

  app.post('/api/credits/adjust-dev', async (req, reply) => {
    // Development-only top-up used to exercise the ledger locally. Never available in production.
    if (env.isProduction || !env.billingDevMode) throw new ApiError(404, 'Not available');
    const ctx = await requireOrg(req, 'OWNER');
    const amount = Number((req.body as { amount?: number })?.amount ?? 0);
    if (!Number.isInteger(amount) || amount <= 0 || amount > 100_000) throw new ApiError(422, 'Amount must be a positive integer under 100,000');
    const result = await grantCredits({ orgId: ctx.orgId, userId: ctx.user.id, operation: 'DEV_TOPUP', amount, note: 'Development top-up' });
    return ok(reply, { balance: result.balance });
  });
}
