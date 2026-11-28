import os from 'node:os';
import {
  env,
  prisma,
  claimJob,
  completeJob,
  failJob,
  requeueStaleJobs,
  runSearch,
  processCampaignBatch,
  enqueue,
  parseJson,
  writeAudit,
  captureException,
} from '@grid/core';

const workerId = `${os.hostname()}:${process.pid}`;
let running = true;
const active = new Set<Promise<void>>();

async function handleJob(job: { id: string; type: string; payload: string; orgId: string | null }) {
  const payload = parseJson<Record<string, unknown>>(job.payload, {});
  switch (job.type) {
    case 'SEARCH_RUN': {
      const searchId = String(payload.searchId ?? '');
      if (!searchId) throw new Error('SEARCH_RUN without searchId');
      await runSearch(searchId, job.id);
      return;
    }
    case 'CAMPAIGN_SEND_BATCH': {
      const campaignId = String(payload.campaignId ?? '');
      if (!campaignId) throw new Error('CAMPAIGN_SEND_BATCH without campaignId');
      await processCampaignBatch(campaignId, job.id);
      return;
    }
    case 'DATA_REFRESH': {
      // Re-analyse saved leads with websites older than the refresh window.
      const stale = await prisma.business.findMany({
        where: {
          website: { not: null },
          OR: [{ lastVerifiedAt: null }, { lastVerifiedAt: { lt: new Date(Date.now() - 30 * 86_400_000) } }],
          savedLeads: { some: {} },
        },
        take: 25,
        select: { id: true },
      });
      for (const business of stale) {
        await enqueue({ type: 'WEBSITE_ANALYSIS', payload: { businessId: business.id }, orgId: job.orgId ?? undefined });
      }
      return;
    }
    case 'WEBSITE_ANALYSIS': {
      const businessId = String(payload.businessId ?? '');
      if (!businessId) throw new Error('WEBSITE_ANALYSIS without businessId');
      const business = await prisma.business.findUnique({ where: { id: businessId } });
      if (!business?.website) return;
      await writeAudit({ action: 'REFRESH_SKIPPED', entity: 'business', entityId: businessId, meta: { reason: 'no_website' } });
      return;
    }
    default:
      throw new Error(`Unknown job type ${job.type}`);
  }
}

async function runLoop(slot: number) {
  while (running) {
    let job = null;
    try {
      job = await claimJob(`${workerId}#${slot}`);
    } catch (error) {
      console.error('[worker] claim failed', error);
      await new Promise((r) => setTimeout(r, 3000));
      continue;
    }
    if (!job) {
      await new Promise((r) => setTimeout(r, env.workerPollMs));
      continue;
    }
    const task = (async () => {
      const started = Date.now();
      try {
        await handleJob(job);
        await completeJob(job.id);
        console.log(`[worker] ${job.type} ${job.id} done in ${Date.now() - started}ms`);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown error';
        console.error(`[worker] ${job.type} ${job.id} failed: ${message}`);
        void captureException(error, { jobId: job.id, jobType: job.type, orgId: job.orgId });
        await failJob(job.id, message, job.type === 'SEARCH_RUN');
      }
    })();
    active.add(task);
    void task.finally(() => active.delete(task));
  }
}

async function maintenance() {
  try {
    const requeued = await requeueStaleJobs();
    if (requeued > 0) console.log(`[worker] re-queued ${requeued} stale job(s)`);
    const due = await prisma.campaign.findMany({
      where: { status: 'SCHEDULED', scheduledAt: { lte: new Date() } },
      take: 10,
    });
    for (const campaign of due) {
      await prisma.campaign.update({ where: { id: campaign.id }, data: { status: 'RUNNING' } });
      await enqueue({ type: 'CAMPAIGN_SEND_BATCH', payload: { campaignId: campaign.id }, orgId: campaign.orgId });
      console.log(`[worker] scheduled campaign ${campaign.id} started`);
    }
  } catch (error) {
    console.error('[worker] maintenance error', error);
  }
}

console.log(`[worker] ${workerId} starting with concurrency ${env.workerConcurrency}`);
await maintenance();
const maintenanceTimer = setInterval(() => void maintenance(), 30_000);

const loops = Array.from({ length: Math.max(1, env.workerConcurrency) }, (_, index) => runLoop(index));
await Promise.all(loops);

const shutdown = async () => {
  running = false;
  clearInterval(maintenanceTimer);
  console.log('[worker] waiting for in-flight jobs');
  await Promise.allSettled([...active]);
  await prisma.$disconnect();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
