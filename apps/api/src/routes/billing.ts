import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma, env, grantCredits, writeAudit, parseJson } from '@grid/core';
import { ApiError, ok, requireOrg } from '../http.js';

function razorpayAuth() {
  return `Basic ${Buffer.from(`${env.razorpayKeyId}:${env.razorpayKeySecret}`).toString('base64')}`;
}

async function applyPaidPayment(input: {
  paymentId: string;
  providerPaymentId?: string;
  raw?: string;
}) {
  const payment = await prisma.payment.findUnique({ where: { id: input.paymentId } });
  if (!payment) throw new ApiError(404, 'Payment not found');
  if (payment.status === 'PAID') return { alreadyApplied: true, payment };

  const plan = await prisma.plan.findUnique({ where: { slug: payment.planSlug } });
  if (!plan) throw new ApiError(500, 'Plan configuration missing');

  const updated = await prisma.$transaction(async (tx) => {
    const current = await tx.payment.findUnique({ where: { id: payment.id } });
    if (!current || current.status === 'PAID') return current;
    const paid = await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: 'PAID',
        providerPaymentId: input.providerPaymentId ?? current.providerPaymentId,
        raw: input.raw ?? current.raw,
        creditsGranted: plan.credits,
      },
    });
    await tx.organization.update({ where: { id: payment.orgId }, data: { planSlug: plan.slug } });
    await tx.subscription.upsert({
      where: { orgId: payment.orgId },
      update: {
        planSlug: plan.slug,
        status: 'ACTIVE',
        provider: payment.provider,
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      },
      create: {
        orgId: payment.orgId,
        planSlug: plan.slug,
        status: 'ACTIVE',
        provider: payment.provider,
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      },
    });
    return paid;
  });

  if (updated && updated.status === 'PAID' && (updated.creditsGranted ?? 0) > 0) {
    await grantCredits({
      orgId: payment.orgId,
      operation: 'PLAN_PURCHASE',
      amount: plan.credits,
      type: 'GRANT',
      referenceId: payment.id,
      idempotencyKey: `payment:${payment.id}`,
      note: `${plan.name} plan purchase`,
    });
  }
  return { alreadyApplied: false, payment: updated };
}

export async function billingRoutes(app: FastifyInstance) {
  app.get('/api/credits', async (req, reply) => {
    const ctx = await requireOrg(req);
    const [account, transactions, usage] = await Promise.all([
      prisma.creditAccount.findUnique({ where: { orgId: ctx.orgId } }),
      prisma.creditTransaction.findMany({ where: { orgId: ctx.orgId }, orderBy: { createdAt: 'desc' }, take: 60 }),
      prisma.creditTransaction.groupBy({
        by: ['operation'],
        where: { orgId: ctx.orgId, type: 'SPEND' },
        _sum: { amount: true },
        _count: { _all: true },
      }),
    ]);
    return ok(reply, {
      balance: account?.balance ?? 0,
      lifetimeGranted: account?.lifetimeGranted ?? 0,
      lifetimeUsed: account?.lifetimeUsed ?? 0,
      transactions: transactions.map((t) => ({
        id: t.id,
        operation: t.operation,
        amount: t.amount,
        type: t.type,
        balanceAfter: t.balanceAfter,
        note: t.note,
        createdAt: t.createdAt,
        referenceId: t.referenceId,
      })),
      usage: usage.map((u) => ({ operation: u.operation, credits: Math.abs(u._sum.amount ?? 0), count: u._count._all })),
      costs: {
        lead: 5,
        websiteAnalysis: 3,
        enrichmentStandard: 8,
        enrichmentAdvanced: 20,
        aiOperation: 1,
      },
    });
  });

  app.get('/api/plans', async (req, reply) => {
    const plans = await prisma.plan.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } });
    return ok(reply, {
      plans: plans.map((p) => ({
        slug: p.slug,
        name: p.name,
        priceInPaise: p.priceInPaise,
        credits: p.credits,
        currency: p.currency,
        features: parseJson<string[]>(p.features, []),
      })),
      provider: env.razorpayKeyId ? 'razorpay' : env.billingDevMode ? 'dev' : null,
    });
  });

  app.get('/api/billing', async (req, reply) => {
    const ctx = await requireOrg(req);
    const [subscription, payments, plan] = await Promise.all([
      prisma.subscription.findUnique({ where: { orgId: ctx.orgId } }),
      prisma.payment.findMany({ where: { orgId: ctx.orgId }, orderBy: { createdAt: 'desc' }, take: 30 }),
      prisma.organization.findUnique({ where: { id: ctx.orgId } }),
    ]);
    return ok(reply, {
      subscription: subscription
        ? {
            planSlug: subscription.planSlug,
            status: subscription.status,
            currentPeriodEnd: subscription.currentPeriodEnd,
            cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
            provider: subscription.provider,
          }
        : null,
      currentPlan: plan?.planSlug ?? 'free',
      payments: payments.map((p) => ({
        id: p.id,
        planSlug: p.planSlug,
        amountInPaise: p.amountInPaise,
        status: p.status,
        provider: p.provider,
        providerOrderId: p.providerOrderId,
        creditsGranted: p.creditsGranted,
        createdAt: p.createdAt,
      })),
      billingDevMode: env.billingDevMode && !env.isProduction,
      providerConfigured: !!(env.razorpayKeyId && env.razorpayKeySecret),
    });
  });

  app.post('/api/billing/checkout', async (req, reply) => {
    const ctx = await requireOrg(req, 'OWNER');
    const planSlug = String((req.body as { planSlug?: string })?.planSlug ?? '');
    const plan = await prisma.plan.findUnique({ where: { slug: planSlug } });
    if (!plan || !plan.isActive) throw new ApiError(404, 'Plan not found');
    if (plan.priceInPaise === 0) throw new ApiError(400, 'The free plan does not require checkout');

    const receipt = `mg_${ctx.orgId.slice(-8)}_${Date.now()}`;
    const providerIsLive = !!(env.razorpayKeyId && env.razorpayKeySecret);

    if (providerIsLive) {
      const response = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: { Authorization: razorpayAuth(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: plan.priceInPaise,
          currency: plan.currency,
          receipt,
          notes: { orgId: ctx.orgId, planSlug: plan.slug },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new ApiError(502, `Razorpay order creation failed: ${text.slice(0, 200)}`, 'PROVIDER_ERROR');
      }
      const order = (await response.json()) as { id: string; amount: number; currency: string };
      const payment = await prisma.payment.create({
        data: {
          orgId: ctx.orgId,
          planSlug: plan.slug,
          amountInPaise: plan.priceInPaise,
          currency: plan.currency,
          status: 'CREATED',
          provider: 'razorpay',
          providerOrderId: order.id,
          receipt,
          raw: JSON.stringify(order),
        },
      });
      return ok(reply, {
        paymentId: payment.id,
        provider: 'razorpay',
        keyId: env.razorpayKeyId,
        orderId: order.id,
        amount: plan.priceInPaise,
        currency: plan.currency,
        simulated: false,
      }, 201);
    }

    if (!env.billingDevMode || env.isProduction) {
      throw new ApiError(503, 'Payments are not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.', 'PROVIDER_NOT_CONFIGURED');
    }

    const payment = await prisma.payment.create({
      data: {
        orgId: ctx.orgId,
        planSlug: plan.slug,
        amountInPaise: plan.priceInPaise,
        currency: plan.currency,
        status: 'CREATED',
        provider: 'dev_simulation',
        receipt,
        raw: JSON.stringify({ simulated: true, note: 'Development mode: no money moves and no Razorpay call is made.' }),
      },
    });
    return ok(reply, {
      paymentId: payment.id,
      provider: 'dev_simulation',
      simulated: true,
      amount: plan.priceInPaise,
      currency: plan.currency,
      note: 'Development mode. Confirm the simulated payment to grant plan credits. This is unavailable in production.',
    }, 201);
  });

  app.post('/api/billing/verify', async (req, reply) => {
    const ctx = await requireOrg(req, 'OWNER');
    const body = (req.body ?? {}) as {
      paymentId?: string;
      razorpay_order_id?: string;
      razorpay_payment_id?: string;
      razorpay_signature?: string;
    };
    if (!body.paymentId) throw new ApiError(422, 'paymentId is required');
    const payment = await prisma.payment.findFirst({ where: { id: body.paymentId, orgId: ctx.orgId } });
    if (!payment) throw new ApiError(404, 'Payment not found');
    if (!env.razorpayKeySecret) throw new ApiError(503, 'Razorpay is not configured', 'PROVIDER_NOT_CONFIGURED');
    if (!body.razorpay_order_id || !body.razorpay_payment_id || !body.razorpay_signature) {
      throw new ApiError(422, 'Razorpay payment fields are required');
    }
    if (payment.providerOrderId && payment.providerOrderId !== body.razorpay_order_id) {
      throw new ApiError(400, 'Order id does not match this payment');
    }
    const expected = crypto
      .createHmac('sha256', env.razorpayKeySecret)
      .update(`${body.razorpay_order_id}|${body.razorpay_payment_id}`)
      .digest('hex');
    const provided = Buffer.from(body.razorpay_signature);
    const expectedBuf = Buffer.from(expected);
    if (provided.length !== expectedBuf.length || !crypto.timingSafeEqual(provided, expectedBuf)) {
      await prisma.payment.update({ where: { id: payment.id }, data: { status: 'FAILED' } });
      throw new ApiError(400, 'Payment signature verification failed', 'SIGNATURE_INVALID');
    }
    const result = await applyPaidPayment({
      paymentId: payment.id,
      providerPaymentId: body.razorpay_payment_id,
      raw: JSON.stringify({ verified: true, razorpay_order_id: body.razorpay_order_id }),
    });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'PAYMENT_VERIFIED', entity: 'payment', entityId: payment.id });
    return ok(reply, { status: 'PAID', alreadyApplied: result.alreadyApplied, planSlug: payment.planSlug });
  });

  app.post('/api/billing/simulate', async (req, reply) => {
    const ctx = await requireOrg(req, 'OWNER');
    if (!env.billingDevMode || env.isProduction) throw new ApiError(404, 'Not available');
    const paymentId = String((req.body as { paymentId?: string })?.paymentId ?? '');
    const payment = await prisma.payment.findFirst({ where: { id: paymentId, orgId: ctx.orgId } });
    if (!payment) throw new ApiError(404, 'Payment not found');
    if (payment.provider !== 'dev_simulation') throw new ApiError(400, 'Only simulated payments can be confirmed this way');
    const result = await applyPaidPayment({ paymentId: payment.id, providerPaymentId: `sim_${payment.id}` });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'PAYMENT_SIMULATED', entity: 'payment', entityId: payment.id });
    return ok(reply, { status: 'PAID', simulated: true, alreadyApplied: result.alreadyApplied, planSlug: payment.planSlug });
  });

  app.post('/api/billing/cancel', async (req, reply) => {
    const ctx = await requireOrg(req, 'OWNER');
    const subscription = await prisma.subscription.findUnique({ where: { orgId: ctx.orgId } });
    if (!subscription) throw new ApiError(404, 'No subscription');
    await prisma.subscription.update({ where: { orgId: ctx.orgId }, data: { cancelAtPeriodEnd: true } });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'SUBSCRIPTION_CANCELED', entity: 'subscription', entityId: subscription.id });
    return ok(reply, { cancelAtPeriodEnd: true });
  });

  app.get('/api/billing/invoices/:id', async (req, reply) => {
    const ctx = await requireOrg(req);
    const { id } = req.params as { id: string };
    const payment = await prisma.payment.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!payment) throw new ApiError(404, 'Invoice not found');
    if (payment.status !== 'PAID') throw new ApiError(409, 'Only paid invoices are available');
    const [org, plan] = await Promise.all([
      prisma.organization.findUnique({ where: { id: payment.orgId } }),
      prisma.plan.findUnique({ where: { slug: payment.planSlug } }),
    ]);
    return ok(reply, {
      invoiceNumber: `MG-${payment.createdAt.getFullYear()}-${payment.id.slice(-6).toUpperCase()}`,
      issuedAt: payment.createdAt,
      organization: org?.name,
      plan: plan?.name,
      amountInPaise: payment.amountInPaise,
      currency: payment.currency,
      status: payment.status,
      credits: payment.creditsGranted,
      provider: payment.provider,
      providerPaymentId: payment.providerPaymentId,
    });
  });
}

export { applyPaidPayment, razorpayAuth };
