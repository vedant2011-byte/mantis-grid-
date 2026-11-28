import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CreditCard, ShieldCheck, TriangleAlert } from 'lucide-react';
import { api } from '@/lib/api';
import { formatCurrency, formatDate, formatNumber } from '@/lib/utils';
import { usePermission } from '@/lib/session';
import { Badge, Button, Card, CardHeader, ErrorState, PageHeader, Skeleton, Stat, useToast } from '@/components/ui';

type Plan = { slug: string; name: string; priceInPaise: number; credits: number; currency: string; features: string[] };
type Billing = {
  subscription: null | { planSlug: string; status: string; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean; provider: string };
  currentPlan: string;
  billingDevMode: boolean;
  providerConfigured: boolean;
  payments: { id: string; planSlug: string; amountInPaise: number; status: string; provider: string; creditsGranted: number; createdAt: string }[];
};

type Checkout = { paymentId: string; provider: string; simulated: boolean; keyId?: string; orderId?: string; amount: number; currency: string; note?: string };

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

function loadRazorpayScript() {
  return new Promise<boolean>((resolve) => {
    if (window.Razorpay) {
      resolve(true);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export default function BillingPage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { isOwner, canAdmin } = usePermission();
  const [workingPlan, setWorkingPlan] = useState<string | null>(null);

  const billing = useQuery({ queryKey: ['billing'], queryFn: () => api<Billing>('/billing') });
  const plans = useQuery({ queryKey: ['plans'], queryFn: () => api<{ plans: Plan[]; provider: string | null }>('/plans') });

  const checkout = useMutation({
    mutationFn: (planSlug: string) => api<Checkout>('/billing/checkout', { method: 'POST', body: { planSlug } }),
    onSuccess: async (result, planSlug) => {
      if (result.simulated) {
        try {
          await api('/billing/simulate', { method: 'POST', body: { paymentId: result.paymentId } });
          toast.push({ tone: 'success', title: 'Simulated payment applied', description: 'Development mode only — no money moved.' });
          void queryClient.invalidateQueries();
        } catch (error) {
          toast.push({ tone: 'error', title: 'Simulation failed', description: (error as Error).message });
        } finally {
          setWorkingPlan(null);
        }
        return;
      }

      const loaded = await loadRazorpayScript();
      if (!loaded || !window.Razorpay) {
        toast.push({ tone: 'error', title: 'Razorpay checkout could not load', description: 'Check your network and try again.' });
        setWorkingPlan(null);
        return;
      }
      const plan = plans.data?.plans.find((item) => item.slug === planSlug);
      const instance = new window.Razorpay({
        key: result.keyId,
        amount: result.amount,
        currency: result.currency,
        order_id: result.orderId,
        name: 'Mantis Grid',
        description: plan ? `${plan.name} plan` : 'Plan purchase',
        handler: (response: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
          api('/billing/verify', {
            method: 'POST',
            body: {
              paymentId: result.paymentId,
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
            },
          })
            .then(() => {
              toast.push({ tone: 'success', title: 'Payment verified', description: 'Credits have been added to your workspace.' });
              void queryClient.invalidateQueries();
            })
            .catch((error: Error) => toast.push({ tone: 'error', title: 'Verification failed', description: error.message }))
            .finally(() => setWorkingPlan(null));
        },
        modal: { ondismiss: () => setWorkingPlan(null) },
        theme: { color: '#127e67' },
      });
      instance.open();
    },
    onError: (error: Error) => {
      setWorkingPlan(null);
      toast.push({ tone: 'error', title: 'Checkout could not start', description: error.message });
    },
  });

  const cancel = useMutation({
    mutationFn: () => api('/billing/cancel', { method: 'POST' }),
    onSuccess: () => {
      toast.push({ tone: 'info', title: 'Subscription cancellation scheduled' });
      void queryClient.invalidateQueries({ queryKey: ['billing'] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not cancel', description: error.message }),
  });

  if (billing.isLoading) return <div className="space-y-4"><Skeleton className="h-8 w-48" /><Skeleton className="h-64" /></div>;
  if (billing.error || !billing.data) return <ErrorState message={(billing.error as Error)?.message ?? 'Billing unavailable'} onRetry={() => billing.refetch()} />;

  const data = billing.data;

  return (
    <div>
      <PageHeader
        title="Billing"
        description="Plans are prepaid credit packs. Payments are verified with an HMAC signature on the server; credits are only granted after verification."
        actions={
          <>
            <Badge tone={data.providerConfigured ? 'success' : 'warning'} dot>{data.providerConfigured ? 'Razorpay live' : 'Razorpay not configured'}</Badge>
            {data.billingDevMode ? <Badge tone="warning" dot>Development mode</Badge> : null}
          </>
        }
      />

      {data.billingDevMode ? (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-[12.5px] text-amber-900">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Payments are simulated locally because Razorpay keys are absent. Simulated purchases grant plan credits so the ledger can be exercised, and this path is refused in production.
          </p>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Current plan" value={<span className="capitalize">{data.currentPlan}</span>} note={data.subscription ? `${data.subscription.status.toLowerCase()}${data.subscription.currentPeriodEnd ? ` until ${formatDate(data.subscription.currentPeriodEnd)}` : ''}` : 'No active subscription'} icon={<CreditCard className="h-4 w-4" />} />
        <Stat label="Payments" value={formatNumber(data.payments.filter((p) => p.status === 'PAID').length)} note="Verified payments only" icon={<ShieldCheck className="h-4 w-4" />} />
        <Stat label="Paid lifetime" value={formatCurrency(data.payments.filter((p) => p.status === 'PAID').reduce((sum, p) => sum + p.amountInPaise, 0))} note="Excludes simulated entries" />
      </div>

      <div className="mt-4 grid gap-3 lg:grid-cols-3">
        {plans.isLoading ? Array.from({ length: 3 }).map((_, index) => <Skeleton key={index} className="h-64" />) : plans.data?.plans.map((plan) => {
          const active = plan.slug === data.currentPlan;
          const featured = plan.slug === 'growth';
          return (
            <Card key={plan.slug} className={featured ? 'border-accent-300 ring-1 ring-accent-200' : undefined}>
              <div className="px-5 py-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-[15px] font-semibold text-ink-900">{plan.name}</h2>
                  {featured ? <Badge tone="accent">Popular</Badge> : active ? <Badge tone="success">Current</Badge> : null}
                </div>
                <p className="mt-2 text-[26px] font-semibold tracking-tight text-ink-900">
                  {plan.priceInPaise === 0 ? 'Free' : formatCurrency(plan.priceInPaise)}
                  {plan.priceInPaise > 0 ? <span className="text-[12px] font-normal text-ink-500"> / month</span> : null}
                </p>
                <p className="text-[12.5px] text-ink-500">{formatNumber(plan.credits)} credits</p>
                <ul className="mt-3 space-y-1.5">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex items-start gap-1.5 text-[12px] text-ink-600">
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-600" /> {feature}
                    </li>
                  ))}
                </ul>
                <Button
                  className="mt-4 w-full"
                  variant={featured ? 'primary' : 'secondary'}
                  disabled={!canAdmin || plan.priceInPaise === 0 || active}
                  loading={workingPlan === plan.slug}
                  onClick={() => {
                    setWorkingPlan(plan.slug);
                    checkout.mutate(plan.slug);
                  }}
                >
                  {plan.priceInPaise === 0 ? 'Included' : active ? 'Active plan' : isOwner ? 'Buy plan' : 'Owner only'}
                </Button>
              </div>
            </Card>
          );
        })}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Payment history" subtitle="Every checkout attempt with its provider state" />
          {data.payments.length === 0 ? (
            <p className="px-5 py-8 text-center text-[12.5px] text-ink-400">No payments yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="table-base">
                <thead><tr><th>Plan</th><th>Amount</th><th>Status</th><th>Provider</th><th>Credits</th><th className="w-32">Date</th></tr></thead>
                <tbody>
                  {data.payments.map((payment) => (
                    <tr key={payment.id}>
                      <td className="capitalize text-[12.5px] text-ink-800">{payment.planSlug}</td>
                      <td className="text-[12.5px] text-ink-700">{formatCurrency(payment.amountInPaise)}{payment.provider === 'dev_simulation' ? <span className="ml-1 text-[10.5px] text-amber-700">(simulated)</span> : null}</td>
                      <td><Badge tone={payment.status === 'PAID' ? 'success' : payment.status === 'FAILED' ? 'danger' : 'neutral'}>{payment.status.toLowerCase()}</Badge></td>
                      <td className="text-[12px] text-ink-500">{payment.provider}</td>
                      <td className="text-[12.5px] text-ink-700">{payment.creditsGranted}</td>
                      <td className="text-[11.5px] text-ink-500">{formatDate(payment.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card>
          <CardHeader title="Subscription" />
          <div className="space-y-2 px-5 py-4 text-[12.5px] text-ink-600">
            {data.subscription ? (
              <>
                <p>Plan <span className="font-medium capitalize text-ink-900">{data.subscription.planSlug}</span></p>
                <p>Status <Badge tone={data.subscription.status === 'ACTIVE' ? 'success' : 'warning'}>{data.subscription.status.toLowerCase()}</Badge></p>
                <p>Renews {data.subscription.currentPeriodEnd ? formatDate(data.subscription.currentPeriodEnd) : '—'}</p>
                {isOwner && data.subscription.status === 'ACTIVE' ? (
                  <Button variant="ghost" size="sm" loading={cancel.isPending} onClick={() => cancel.mutate()}>Cancel at period end</Button>
                ) : null}
              </>
            ) : (
              <p>No subscription. Credits can still be used from the free grant and admin adjustments.</p>
            )}
            <p className="border-t border-ink-100 pt-2 text-[11.5px] text-ink-400">
              Invoices are stored per payment and downloadable from the API for the workspace owner.
            </p>
          </div>
        </Card>
      </div>
    </div>
  );
}
