import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Copy, PlugZap } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { Badge, Button, Card, CardHeader, ErrorState, Input, Label, PageHeader, Select, Skeleton, useToast } from '@/components/ui';

type Integrations = {
  integrations: { provider: string; name: string; status: string; detail: string }[];
  stored: { provider: string; status: string; updatedAt: string; config: Record<string, unknown> }[];
  webhookUrls: { resend: string; razorpay: string };
  actionRequired: string[];
};

export default function IntegrationsPage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [value, setValue] = useState('');
  const [channel, setChannel] = useState('EMAIL');

  const integrations = useQuery({ queryKey: ['integrations'], queryFn: () => api<Integrations>('/integrations') });
  const suppressions = useQuery({
    queryKey: ['suppressions'],
    queryFn: () => api<{ suppressions: { id: string; value: string; channel: string; reason: string | null; createdAt: string }[] }>('/suppressions'),
  });

  const addSuppression = useMutation({
    mutationFn: () => api('/suppressions', { method: 'POST', body: { value: value.trim(), channel } }),
    onSuccess: () => {
      setValue('');
      toast.push({ tone: 'success', title: 'Address suppressed' });
      void queryClient.invalidateQueries({ queryKey: ['suppressions'] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not add suppression', description: error.message }),
  });

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.push({ tone: 'success', title: 'Copied' });
    } catch {
      toast.push({ tone: 'error', title: 'Could not copy', description: 'Select the text and copy it manually.' });
    }
  };

  return (
    <div>
      <PageHeader
        title="Integrations"
        description="Provider status is read from the server environment. Nothing is shown as connected unless the credential is present and the adapter is active."
      />

      {integrations.data?.actionRequired.length ? (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-[12.5px] text-amber-900">
          <p className="font-medium">Still required</p>
          <ul className="mt-1 list-disc pl-4">
            {integrations.data.actionRequired.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Providers" subtitle="Server-side adapters and their current state" />
          {integrations.isLoading ? (
            <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, index) => <Skeleton key={index} className="h-12" />)}</div>
          ) : integrations.error ? (
            <div className="p-4"><ErrorState message={(integrations.error as Error).message} onRetry={() => integrations.refetch()} /></div>
          ) : (
            <div className="divide-y divide-ink-100">
              {integrations.data?.integrations.map((integration) => (
                <div key={integration.provider} className="flex items-start gap-3 px-5 py-3">
                  <span className="mt-0.5 rounded-md border border-ink-200 p-1.5 text-ink-500"><PlugZap className="h-3.5 w-3.5" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-[13px] font-medium text-ink-900">{integration.name}</p>
                      <Badge tone={integration.status === 'CONNECTED_VIA_ENV' ? 'success' : integration.status === 'PARTIAL' ? 'warning' : 'neutral'}>
                        {integration.status.toLowerCase().replace(/_/g, ' ')}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-[11.5px] leading-snug text-ink-500">{integration.detail}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Webhook endpoints" subtitle="Register these with each provider; signatures are verified" />
            <div className="space-y-3 px-5 py-4">
              {integrations.data
                ? [
                    { label: 'Resend', url: integrations.data.webhookUrls.resend, secret: 'RESEND_WEBHOOK_SECRET' },
                    { label: 'Razorpay', url: integrations.data.webhookUrls.razorpay, secret: 'RAZORPAY_WEBHOOK_SECRET' },
                  ].map((item) => (
                    <div key={item.label}>
                      <Label hint={item.secret}>{item.label}</Label>
                      <div className="flex gap-2">
                        <Input readOnly value={item.url || '(set API_URL to print the public URL)'} className="font-mono text-[11.5px]" />
                        <Button variant="secondary" onClick={() => copy(item.url)} aria-label="Copy webhook URL"><Copy className="h-3.5 w-3.5" /></Button>
                      </div>
                    </div>
                  ))
                : null}
              <p className="text-[11.5px] text-ink-400">Webhook receivers reject unsigned or tampered payloads with 4xx and log the attempt.</p>
            </div>
          </Card>

          <Card>
            <CardHeader title="Suppression list" subtitle="Never contacted, regardless of campaign" action={<Badge tone="neutral">{suppressions.data?.suppressions.length ?? 0}</Badge>} />
            <div className="flex flex-wrap items-end gap-2 border-b border-ink-100 px-5 py-3">
              <div className="min-w-[160px] flex-1">
                <Label>Address or phone</Label>
                <Input value={value} onChange={(event) => setValue(event.target.value)} placeholder="ops@example.com" />
              </div>
              <Select value={channel} onChange={(event) => setChannel(event.target.value)} className="h-9 w-[120px]">
                <option value="EMAIL">Email</option>
                <option value="WHATSAPP">WhatsApp</option>
              </Select>
              <Button loading={addSuppression.isPending} disabled={value.trim().length < 3} onClick={() => addSuppression.mutate()}>
                <Ban className="h-3.5 w-3.5" /> Suppress
              </Button>
            </div>
            {suppressions.data?.suppressions.length === 0 ? (
              <p className="px-5 py-5 text-[12.5px] text-ink-400">No suppressed addresses. Bounces and complaints are added automatically.</p>
            ) : (
              <div className="max-h-[260px] divide-y divide-ink-100 overflow-y-auto">
                {suppressions.data?.suppressions.map((record) => (
                  <div key={record.id} className="flex items-center justify-between gap-3 px-5 py-2">
                    <div className="min-w-0">
                      <p className="truncate text-[12.5px] text-ink-800">{record.value}</p>
                      <p className="text-[11px] text-ink-400">{record.channel.toLowerCase()} · {record.reason ?? 'no reason'} · {formatDate(record.createdAt)}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
