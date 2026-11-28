import { prisma } from './db.js';

/**
 * Durable queue on the primary database. The API never executes discovery or
 * enrichment inline; it enqueues a row and the worker claims it. Redis+BullMQ
 * can replace this without touching callers (same claim/handler contract).
 */

export type JobType =
  | 'SEARCH_RUN'
  | 'WEBSITE_ANALYSIS'
  | 'ENRICHMENT_RUN'
  | 'CAMPAIGN_LAUNCH'
  | 'CAMPAIGN_SEND_BATCH'
  | 'DATA_REFRESH'
  | 'IMPORT_PROCESS';

export async function enqueue(input: {
  type: JobType;
  payload?: Record<string, unknown>;
  orgId?: string;
  runAt?: Date;
  maxAttempts?: number;
}) {
  return prisma.job.create({
    data: {
      type: input.type,
      payload: JSON.stringify(input.payload ?? {}),
      orgId: input.orgId,
      runAt: input.runAt ?? new Date(),
      maxAttempts: input.maxAttempts ?? 3,
    },
  });
}

export async function updateJobProgress(jobId: string, progress: number, stage: string) {
  await prisma.job.update({
    where: { id: jobId },
    data: { progress: Math.max(0, Math.min(100, Math.round(progress))), stage },
  });
}

/**
 * Claim one queued job. The conditional update guards against two workers
 * taking the same row on SQLite and PostgreSQL alike.
 */
export async function claimJob(workerId: string) {
  const candidates = await prisma.job.findMany({
    where: { status: 'QUEUED', runAt: { lte: new Date() } },
    orderBy: [{ runAt: 'asc' }, { createdAt: 'asc' }],
    take: 5,
  });
  for (const candidate of candidates) {
    const claimed = await prisma.job.updateMany({
      where: { id: candidate.id, status: 'QUEUED' },
      data: { status: 'RUNNING', lockedAt: new Date(), lockedBy: workerId, attempts: { increment: 1 } },
    });
    if (claimed.count === 1) {
      return prisma.job.findUnique({ where: { id: candidate.id } });
    }
  }
  return null;
}

export async function completeJob(id: string) {
  await prisma.job.update({
    where: { id },
    data: { status: 'SUCCEEDED', progress: 100, stage: 'done', lastError: null },
  });
}

export async function failJob(id: string, error: string, retryable = true) {
  const job = await prisma.job.findUnique({ where: { id } });
  if (!job) return;
  const shouldRetry = retryable && job.attempts < job.maxAttempts;
  await prisma.job.update({
    where: { id },
    data: {
      status: shouldRetry ? 'QUEUED' : 'FAILED',
      lastError: error.slice(0, 2000),
      lockedAt: null,
      lockedBy: null,
      runAt: new Date(Date.now() + Math.min(60_000, 2 ** job.attempts * 2000)),
      stage: shouldRetry ? 'retrying' : 'failed',
    },
  });
}

/** Re-queue stale RUNNING jobs (worker crash / restart safety). */
export async function requeueStaleJobs(maxAgeMs = 10 * 60 * 1000) {
  const cutoff = new Date(Date.now() - maxAgeMs);
  const stale = await prisma.job.findMany({ where: { status: 'RUNNING', lockedAt: { lt: cutoff } } });
  for (const job of stale) {
    await prisma.job.update({
      where: { id: job.id },
      data: {
        status: job.attempts >= job.maxAttempts ? 'FAILED' : 'QUEUED',
        lastError: 'Worker lease expired; job re-queued.',
        lockedAt: null,
        lockedBy: null,
        stage: 'requeued',
      },
    });
  }
  return stale.length;
}

export async function cancelJob(id: string) {
  await prisma.job.updateMany({
    where: { id, status: { in: ['QUEUED', 'RUNNING'] } },
    data: { status: 'CANCELED', stage: 'canceled' },
  });
}
