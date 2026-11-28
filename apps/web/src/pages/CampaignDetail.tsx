import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CalendarClock, Pause, Play, RefreshCw, Send, Square, TestTube2 } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, formatNumber, relativeTime } from '@/lib/utils';
import { Badge, Button, Card, CardHeader, ErrorState, Input, Label, Modal, PageHeader, Skeleton, Stat, useToast } from '@/components/ui';

type Detail = {
  id: string;
  name: string;
  channel: string;
  status: string;
  subject: string;
  body: string;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  emailConfigured: boolean;
  whatsappConfigured: boolean;
  stats: { total: number; queued?: number; sent: number; delivered?: number; failed?: number; replied: number; replyRate?: number };
  recipients: { id: string; businessName: string | null; email: string | null; phone: string | null; status: string; error: string | null; sentAt: string | null; deliveredAt: string | null; repliedAt: string | null }[];
  messages: { id: string; subject: string | null; body: string; status: string; error: string | null; sentAt: string | null; providerMessageId: string | null }[];
  events: { id: string; type: string; at: string; payload: Record<string, unknown> }[];
};

const STATUS_TONE: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
  DELIVERED: 'success',
  SENT: 'info',
  REPLIED: 'success',
  QUEUED: 'neutral',
  SKIPPED: 'warning',
  FAILED: 'danger',
  BOUNCED: 'danger',
  UNSUBSCRIBED: 'warning',
};

export default function CampaignDetailPage() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [launchOpen, setLaunchOpen] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduledAt, setScheduledAt] = useState('');
  const [testTo, setTestTo] = useState('');

  const campaign = useQuery({
    queryKey: ['campaign', id],
    queryFn: () => api<Detail>(`/campaigns/${id}`),
    enabled: !!id,
    refetchInterval: (query) => (['RUNNING', 'SCHEDULED'].includes(query.state.data?.status ?? '') ? 5000 : false),
  });

  const action = useMutation({
    mutationFn: (input: { path: string; body?: unknown }) => api(`/campaigns/${id}/${input.path}`, { method: 'POST', body: input.body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['campaign', id] });
      void queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Action failed', description: error.message }),
  });

  const sendTest = useMutation({
    mutationFn: () => api<{ status: string; provider: string; note: string | null }>(`/campaigns/${id}/test`, { method: 'POST', body: { to: testTo } }),
    onSuccess: (result) => {
      toast.push({
        tone: result.status === 'SENT' ? 'success' : 'info',
        title: result.status === 'SENT' ? 'Test sent' : `Test not delivered (${result.status.toLowerCase()})`,
        description: result.note ?? `${result.provider} accepted the message.`,
      });
      setTestOpen(false);
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Test failed', description: error.message }),
  });

  const markReplied = useMutation({
    mutationFn: (recipientId: string) => api(`/campaigns/${id}/mark-replied`, { method: 'POST', body: { recipientId } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['campaign', id] });
      toast.push({ tone: 'success', title: 'Marked as replied' });
    },
  });

  if (campaign.isLoading) return <div className="space-y-4"><Skeleton className="h-8 w-64" /><Skeleton className="h-24" /><Skeleton className="h-96" /></div>;
  if (campaign.error || !campaign.data) return <ErrorState message={(campaign.error as Error)?.message ?? 'Campaign unavailable'} onRetry={() => campaign.refetch()} />;

  const data = campaign.data;
  const configured = data.channel === 'EMAIL' ? data.emailConfigured : data.channel === 'WHATSAPP' ? data.whatsappConfigured : true;
  const canLaunch = ['DRAFT', 'PAUSED', 'SCHEDULED'].includes(data.status);
  const providerLabel = data.channel === 'EMAIL' ? 'RESEND_API_KEY' : data.channel === 'WHATSAPP' ? 'WhatsApp Cloud API' : 'manual';

  return (
    <div>
      <Link to="/campaigns" className="mb-3 inline-flex items-center gap-1.5 text-[12.5px] font-medium text-ink-500 hover:text-ink-800">
        <ArrowLeft className="h-3.5 w-3.5" /> All campaigns
      </Link>

      <PageHeader
        title={data.name}
        description={`${data.channel.toLowerCase()} · created ${formatDate(data.createdAt, true)}${data.startedAt ? ` · started ${relativeTime(data.startedAt)}` : ''}`}
        actions={
          <>
            <Badge tone={data.status === 'COMPLETED' ? 'success' : data.status === 'PAUSED' ? 'warning' : data.status === 'CANCELED' ? 'neutral' : 'info'} dot>
              {data.status.toLowerCase()}
            </Badge>
            <Button variant="secondary" onClick={() => setTestOpen(true)} disabled={!configured}>
              <TestTube2 className="h-4 w-4" /> Send test
            </Button>
            {['DRAFT', 'SCHEDULED'].includes(data.status) ? (
              <Button variant="secondary" onClick={() => setScheduleOpen(true)} disabled={!configured}>
                <CalendarClock className="h-4 w-4" /> Schedule
              </Button>
            ) : null}
            {canLaunch ? (
              <Button onClick={() => setLaunchOpen(true)} disabled={!configured}>
                <Send className="h-4 w-4" /> Launch
              </Button>
            ) : null}
            {data.status === 'RUNNING' ? (
              <Button variant="secondary" loading={action.isPending} onClick={() => action.mutate({ path: 'pause' })}>
                <Pause className="h-4 w-4" /> Pause
              </Button>
            ) : null}
            {data.status === 'PAUSED' ? (
              <Button variant="secondary" loading={action.isPending} onClick={() => action.mutate({ path: 'resume' })}>
                <Play className="h-4 w-4" /> Resume
              </Button>
            ) : null}
            {(data.stats.failed ?? 0) > 0 ? (
              <Button variant="secondary" loading={action.isPending} onClick={() => action.mutate({ path: 'retry-failed' })}>
                <RefreshCw className="h-4 w-4" /> Retry failed
              </Button>
            ) : null}
            {['DRAFT', 'PAUSED', 'SCHEDULED', 'RUNNING'].includes(data.status) ? (
              <Button variant="ghost" onClick={() => action.mutate({ path: 'cancel' })}>
                <Square className="h-3.5 w-3.5" /> Cancel
              </Button>
            ) : null}
          </>
        }
      />

      {!configured ? (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-[12.5px] text-amber-900">
          This channel has no provider configured ({providerLabel}). Sending is disabled rather than simulated.
        </div>
      ) : null}

      {data.status === 'SCHEDULED' && data.scheduledAt ? (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-[12.5px] text-sky-900">
          <CalendarClock className="h-3.5 w-3.5" />
          Scheduled for {formatDate(data.scheduledAt, true)}. The worker launches it at that time; nothing has been sent yet.
          <Button variant="ghost" size="sm" className="ml-auto" loading={action.isPending} onClick={() => action.mutate({ path: 'unschedule' })}>
            Return to draft
          </Button>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Recipients" value={formatNumber(data.stats.total)} note={`${data.stats.queued ?? 0} queued`} />
        <Stat label="Sent" value={formatNumber(data.stats.sent)} note="Accepted by the provider" />
        <Stat label="Delivered" value={formatNumber(data.stats.delivered ?? 0)} note="From provider webhooks" />
        <Stat label="Replied" value={formatNumber(data.stats.replied)} note={`${data.stats.replyRate ?? 0}% reply rate`} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Recipients" subtitle="Each row keeps its real delivery state and error" />
          {data.recipients.length === 0 ? (
            <p className="px-5 py-8 text-center text-[12.5px] text-ink-400">No recipients.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Business</th>
                    <th>Address</th>
                    <th className="w-24">Status</th>
                    <th>Detail</th>
                    <th className="w-24" />
                  </tr>
                </thead>
                <tbody>
                  {data.recipients.map((recipient) => (
                    <tr key={recipient.id}>
                      <td className="text-[12.5px] font-medium text-ink-900">{recipient.businessName ?? '—'}</td>
                      <td className="max-w-[200px] truncate text-[12px] text-ink-600">{recipient.email ?? recipient.phone ?? 'no address'}</td>
                      <td><Badge tone={STATUS_TONE[recipient.status] ?? 'neutral'}>{recipient.status.toLowerCase()}</Badge></td>
                      <td className="max-w-[260px] text-[11.5px] text-ink-500">
                        {recipient.error ?? (recipient.deliveredAt ? `delivered ${relativeTime(recipient.deliveredAt)}` : recipient.sentAt ? `sent ${relativeTime(recipient.sentAt)}` : '—')}
                      </td>
                      <td>
                        {recipient.status !== 'REPLIED' && recipient.status !== 'SKIPPED' ? (
                          <button onClick={() => markReplied.mutate(recipient.id)} className="text-[11.5px] font-medium text-accent-700 hover:underline">
                            Mark replied
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Message" subtitle={data.subject || 'No subject'} />
            <pre className="max-h-[320px] overflow-y-auto whitespace-pre-wrap px-5 py-4 font-sans text-[12.5px] leading-relaxed text-ink-700">{data.body}</pre>
          </Card>
          <Card>
            <CardHeader title="Provider events" subtitle={`${data.events.length} webhook events`} />
            {data.events.length === 0 ? (
              <p className="px-5 py-6 text-[12.5px] text-ink-400">No webhook events yet.</p>
            ) : (
              <div className="max-h-[220px] divide-y divide-ink-100 overflow-y-auto">
                {data.events.map((event) => (
                  <div key={event.id} className="flex items-center justify-between gap-2 px-5 py-2">
                    <span className="text-[12px] text-ink-700">{event.type}</span>
                    <span className="text-[11px] text-ink-400">{relativeTime(event.at)}</span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>

      <Modal
        open={launchOpen}
        onClose={() => setLaunchOpen(false)}
        title="Launch this campaign?"
        description="Messages will be sent to every recipient with a usable address. Suppressed addresses are skipped automatically."
        footer={
          <>
            <Button variant="secondary" onClick={() => setLaunchOpen(false)}>Not yet</Button>
            <Button
              loading={action.isPending}
              onClick={() =>
                action.mutate(
                  { path: 'launch', body: { confirm: true } },
                  {
                    onSuccess: () => {
                      setLaunchOpen(false);
                      toast.push({ tone: 'info', title: 'Campaign queued', description: 'The worker will send within its rate limit.' });
                    },
                  },
                )
              }
            >
              Launch campaign
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-ink-600">
          {data.stats.total} recipients via {data.channel.toLowerCase()}. This action sends real messages and cannot be undone once the worker starts.
        </p>
      </Modal>

      <Modal
        open={scheduleOpen}
        onClose={() => setScheduleOpen(false)}
        title="Schedule this campaign"
        description="The worker sends it at the chosen time. You can return it to draft any time before then."
        footer={
          <>
            <Button variant="secondary" onClick={() => setScheduleOpen(false)}>Cancel</Button>
            <Button
              loading={action.isPending}
              disabled={!scheduledAt}
              onClick={() => {
                const when = new Date(scheduledAt);
                if (Number.isNaN(when.getTime())) {
                  toast.push({ tone: 'error', title: 'Pick a valid date and time' });
                  return;
                }
                action.mutate(
                  { path: 'schedule', body: { scheduledAt: when.toISOString() } },
                  {
                    onSuccess: () => {
                      setScheduleOpen(false);
                      toast.push({ tone: 'success', title: 'Campaign scheduled', description: `Queued for ${formatDate(when.toISOString(), true)}.` });
                    },
                  },
                );
              }}
            >
              Schedule
            </Button>
          </>
        }
      >
        <div>
          <Label hint="your local time">Send at</Label>
          <Input type="datetime-local" value={scheduledAt} onChange={(event) => setScheduledAt(event.target.value)} />
          <p className="mt-2 text-[12px] text-ink-500">At least one minute in the future. The scheduler is part of the worker process, so it must be running.</p>
        </div>
      </Modal>

      <Modal
        open={testOpen}
        onClose={() => setTestOpen(false)}
        title="Send a test copy"
        description="Uses the same provider and template rendering as a real send."
        footer={
          <>
            <Button variant="secondary" onClick={() => setTestOpen(false)}>Cancel</Button>
            <Button loading={sendTest.isPending} disabled={!testTo.includes('@')} onClick={() => sendTest.mutate()}>Send test</Button>
          </>
        }
      >
        <div><Label>Your email</Label><Input value={testTo} onChange={(event) => setTestTo(event.target.value)} placeholder="you@company.com" /></div>
      </Modal>
    </div>
  );
}
