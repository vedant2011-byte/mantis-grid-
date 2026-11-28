import { prisma, json } from './db.js';

export async function writeAudit(input: {
  orgId?: string | null;
  userId?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  meta?: Record<string, unknown>;
  ip?: string | null;
}) {
  await prisma.auditLog.create({
    data: {
      orgId: input.orgId ?? null,
      userId: input.userId ?? null,
      action: input.action,
      entity: input.entity,
      entityId: input.entityId ?? null,
      meta: json(input.meta ?? {}),
      ip: input.ip ?? null,
    },
  });
}

export async function notify(input: {
  orgId: string;
  userId?: string | null;
  type: string;
  title: string;
  body?: string;
}) {
  await prisma.notification.create({
    data: { orgId: input.orgId, userId: input.userId ?? null, type: input.type, title: input.title, body: input.body ?? '' },
  });
}

export async function logActivity(input: {
  orgId: string;
  savedLeadId: string;
  userId?: string | null;
  type: string;
  body: string;
  meta?: Record<string, unknown>;
}) {
  await prisma.$transaction([
    prisma.leadActivity.create({
      data: {
        orgId: input.orgId,
        savedLeadId: input.savedLeadId,
        userId: input.userId ?? null,
        type: input.type,
        body: input.body,
        meta: json(input.meta ?? {}),
      },
    }),
    prisma.savedLead.update({ where: { id: input.savedLeadId }, data: { lastActivityAt: new Date() } }),
  ]);
}
