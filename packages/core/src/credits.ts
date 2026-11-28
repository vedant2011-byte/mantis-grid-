import { Prisma } from '@prisma/client';
import { CREDIT_COSTS } from '@grid/shared';
import { prisma } from './db.js';

export class InsufficientCreditsError extends Error {
  code = 'INSUFFICIENT_CREDITS' as const;
  constructor(
    public required: number,
    public available: number,
  ) {
    super(`This action needs ${required} credits; the workspace has ${available}.`);
  }
}

export type CreditOp = keyof typeof CREDIT_COSTS;

export function costOf(operation: CreditOp, quantity = 1): number {
  return CREDIT_COSTS[operation] * quantity;
}

export async function ensureAccount(orgId: string) {
  return prisma.creditAccount.upsert({
    where: { orgId },
    update: {},
    create: { orgId, balance: 0 },
  });
}

export async function getBalance(orgId: string): Promise<number> {
  const account = await prisma.creditAccount.findUnique({ where: { orgId } });
  return account?.balance ?? 0;
}

/**
 * Atomic, idempotent debit. Balance is only ever changed inside a transaction
 * and the caller's estimate is never trusted.
 */
export async function chargeCredits(input: {
  orgId: string;
  userId?: string | null;
  operation: string;
  amount: number;
  referenceId?: string;
  idempotencyKey?: string;
  note?: string;
}) {
  if (input.amount <= 0) throw new Error('Credit amount must be positive');
  if (input.idempotencyKey) {
    const existing = await prisma.creditTransaction.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) return { transaction: existing, replayed: true, balance: existing.balanceAfter };
  }

  return prisma.$transaction(async (tx) => {
    const account = await tx.creditAccount.upsert({
      where: { orgId: input.orgId },
      update: {},
      create: { orgId: input.orgId, balance: 0 },
    });
    if (account.balance < input.amount) {
      throw new InsufficientCreditsError(input.amount, account.balance);
    }
    const updated = await tx.creditAccount.update({
      where: { orgId: input.orgId },
      data: {
        balance: { decrement: input.amount },
        lifetimeUsed: { increment: input.amount },
      },
    });
    const transaction = await tx.creditTransaction.create({
      data: {
        orgId: input.orgId,
        userId: input.userId ?? null,
        operation: input.operation,
        amount: -input.amount,
        type: 'SPEND',
        balanceAfter: updated.balance,
        referenceId: input.referenceId,
        idempotencyKey: input.idempotencyKey,
        note: input.note ?? '',
      },
    });
    return { transaction, replayed: false, balance: updated.balance };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function grantCredits(input: {
  orgId: string;
  userId?: string | null;
  operation: string;
  amount: number;
  type?: 'GRANT' | 'REFUND' | 'ADJUSTMENT';
  referenceId?: string;
  idempotencyKey?: string;
  note?: string;
}) {
  if (input.amount <= 0) throw new Error('Credit amount must be positive');
  if (input.idempotencyKey) {
    const existing = await prisma.creditTransaction.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) return { transaction: existing, replayed: true, balance: existing.balanceAfter };
  }
  return prisma.$transaction(async (tx) => {
    await tx.creditAccount.upsert({
      where: { orgId: input.orgId },
      update: {},
      create: { orgId: input.orgId, balance: 0 },
    });
    const updated = await tx.creditAccount.update({
      where: { orgId: input.orgId },
      data: {
        balance: { increment: input.amount },
        lifetimeGranted: { increment: input.amount },
      },
    });
    const transaction = await tx.creditTransaction.create({
      data: {
        orgId: input.orgId,
        userId: input.userId ?? null,
        operation: input.operation,
        amount: input.amount,
        type: input.type ?? 'GRANT',
        balanceAfter: updated.balance,
        referenceId: input.referenceId,
        idempotencyKey: input.idempotencyKey,
        note: input.note ?? '',
      },
    });
    return { transaction, replayed: false, balance: updated.balance };
  });
}

/** Refund a SPEND transaction exactly once, keyed on the original transaction. */
export async function refundTransaction(input: {
  transactionId: string;
  reason: string;
  userId?: string | null;
}) {
  const original = await prisma.creditTransaction.findUnique({ where: { id: input.transactionId } });
  if (!original) throw new Error('Transaction not found');
  if (original.type !== 'SPEND') throw new Error('Only spend transactions can be refunded');
  const amount = Math.abs(original.amount);
  return grantCredits({
    orgId: original.orgId,
    userId: input.userId ?? original.userId,
    operation: `${original.operation}_refund`,
    amount,
    type: 'REFUND',
    referenceId: original.id,
    idempotencyKey: `refund:${original.id}`,
    note: input.reason,
  });
}
