import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Mail, MessageCircle, Plus, Send } from 'lucide-react';
import { api } from '@/lib/api';
import { formatNumber, relativeTime } from '@/lib/utils';
import { Badge, Button, Card, CardHeader, EmptyState, ErrorState, Input, Label, Modal, PageHeader, Progress, Select, Skeleton, Textarea, useToast } from '@/components/ui';

type CampaignStats = { total: number; queued?: number; sent: number; delivered?: number; failed?: number; replied: number; replyRate?: number };
type Campaign = {
  id: string;
  name: string;
  channel: string;
  status: string;
  subject: string;
  scheduledAt: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  stats: CampaignStats;
};

const TEMPLATE = `Hi {{contactName}},

I noticed {{businessName}} in {{city}} — one thing stood out on your website.

We help {{industry}} businesses fix exactly that. Would a 10-minute call this week be useful?

{{senderName}}
{{senderCompany}}`;

export default function CampaignsPage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [channel, setChannel] = useState<'EMAIL' | 'WHATSAPP' | 'LINKEDIN_MANUAL'>('EMAIL');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState(TEMPLATE);
  const [selected, setSelected] = useState<string[]>([]);

  const campaigns = useQuery({
    queryKey: ['campaigns'],
    queryFn: () => api<{ campaigns: Campaign[]; emailConfigured: boolean; whatsappConfigured: boolean }>('/campaigns'),
  });

  const leads = useQuery({
    queryKey: ['leads-for-campaign'],
    queryFn: () => api<{ total: number; leads: { id: string; name: string; city: string | null; score: number | null; stage: string }[] }>('/leads?pageSize=100'),
    enabled: open,
  });

  const create = useMutation({
    mutationFn: () =>
      api<{ id: string }>('/campaigns', {
        method: 'POST',
        body: { name: name.trim(), channel, subject: (subject || name).trim(), body: body.trim(), savedLeadIds: selected, scheduledAt: null },
      }),
    onSuccess: (data) => {
      toast.push({ tone: 'success', title: 'Campaign created as a draft', description: 'Nothing has been sent. Launch it from the campaign page.' });
      setOpen(false);
      setName('');
      setSelected([]);
      void queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      window.location.assign(`/campaigns/${data.id}`);
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not create the campaign', description: error.message }),
  });

  return (
    <div>
      <PageHeader
        title="Campaigns"
        description="Create a campaign from saved leads, preview the rendered copy, then launch. Delivery numbers come from provider events — nothing is marked sent unless the provider accepted it."
        actions={<Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> New campaign</Button>}
      />

      {!campaigns.data?.emailConfigured ? (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-[12.5px] text-amber-900">
          No email provider is configured. You can build and preview campaigns, but launching email is blocked until <code className="rounded bg-white/70 px-1">RESEND_API_KEY</code> is set on the API and worker.
        </div>
      ) : null}

      <Card>
        <CardHeader
          title="All campaigns"
          subtitle={`${campaigns.data?.campaigns.length ?? 0} total`}
          action={
            campaigns.data ? (
              <div className="flex items-center gap-1.5">
                <Badge tone={campaigns.data.emailConfigured ? 'success' : 'warning'} dot>Email {campaigns.data.emailConfigured ? 'live' : 'not configured'}</Badge>
                <Badge tone={campaigns.data.whatsappConfigured ? 'success' : 'warning'} dot>WhatsApp {campaigns.data.whatsappConfigured ? 'live' : 'not configured'}</Badge>
              </div>
            ) : null
          }
        />
        {campaigns.isLoading ? (
          <div className="space-y-2 p-4">{Array.from({ length: 4 }).map((_, index) => <Skeleton key={index} className="h-16" />)}</div>
        ) : campaigns.error ? (
          <div className="p-4"><ErrorState message={(campaigns.error as Error).message} onRetry={() => campaigns.refetch()} /></div>
        ) : campaigns.data?.campaigns.length === 0 ? (
          <EmptyState icon={<Send className="h-4 w-4" />} title="No campaigns yet" description="Pick leads from your pipeline and draft the first outreach." action={<Button size="sm" onClick={() => setOpen(true)}>Create campaign</Button>} />
        ) : (
          <div className="divide-y divide-ink-100">
            {campaigns.data?.campaigns.map((campaign) => {
              const sentRate = campaign.stats.total > 0 ? (campaign.stats.sent / campaign.stats.total) * 100 : 0;
              return (
                <Link key={campaign.id} to={`/campaigns/${campaign.id}`} className="flex items-start gap-3 px-5 py-3.5 hover:bg-ink-50">
                  <span className="mt-0.5 rounded-md border border-ink-200 p-1.5 text-ink-500">
                    {campaign.channel === 'WHATSAPP' ? <MessageCircle className="h-4 w-4" /> : <Mail className="h-4 w-4" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-[13px] font-medium text-ink-900">{campaign.name}</p>
                      <Badge tone={campaign.status === 'COMPLETED' ? 'success' : campaign.status === 'FAILED' ? 'danger' : campaign.status === 'PAUSED' ? 'warning' : 'info'}>
                        {campaign.status.toLowerCase()}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-ink-500">
                      {campaign.channel.toLowerCase()} · {formatNumber(campaign.stats.sent)}/{formatNumber(campaign.stats.total)} sent · {campaign.stats.replied} replied · created {relativeTime(campaign.createdAt)}
                    </p>
                    <Progress value={sentRate} className="mt-2 max-w-[320px]" />
                  </div>
                  <ArrowRight className="mt-2 h-3.5 w-3.5 shrink-0 text-ink-300" />
                </Link>
              );
            })}
          </div>
        )}
      </Card>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New campaign"
        description="Saved as a draft. Launching is a separate, explicit step."
        width="xl"
        footer={
          <>
            <span className="mr-auto text-[11.5px] text-ink-500">{selected.length} lead{selected.length === 1 ? '' : 's'} selected</span>
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              loading={create.isPending}
              disabled={name.trim().length < 2 || body.trim().length < 10 || selected.length === 0}
              onClick={() => create.mutate()}
            >
              Create draft
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label>Campaign name</Label><Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Pune dental clinics — March" /></div>
            <div>
              <Label>Channel</Label>
              <Select value={channel} onChange={(event) => setChannel(event.target.value as typeof channel)}>
                <option value="EMAIL">Email</option>
                <option value="WHATSAPP">WhatsApp</option>
                <option value="LINKEDIN_MANUAL">LinkedIn (manual)</option>
              </Select>
            </div>
          </div>
          {channel === 'EMAIL' ? (
            <div><Label>Subject</Label><Input value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="Quick idea for {{businessName}}" /></div>
          ) : null}
          <div>
            <Label hint="placeholders: {{businessName}}, {{city}}, {{industry}}, {{contactName}}, {{firstName}}, {{senderName}}, {{senderCompany}}, {{website}}">Message</Label>
            <Textarea value={body} onChange={(event) => setBody(event.target.value)} className="min-h-[180px] font-mono text-[12px]" />
          </div>
          <div>
            <Label hint={`${selected.length} selected`}>Recipients (saved leads)</Label>
            <div className="max-h-[180px] overflow-y-auto rounded-lg border border-ink-200">
              {leads.isLoading ? (
                <p className="px-3 py-3 text-[12px] text-ink-500">Loading leads…</p>
              ) : (leads.data?.leads.length ?? 0) === 0 ? (
                <p className="px-3 py-3 text-[12px] text-ink-500">No saved leads yet.</p>
              ) : (
                leads.data?.leads.map((lead) => (
                  <label key={lead.id} className="flex cursor-pointer items-center gap-2 border-b border-ink-100 px-3 py-1.5 last:border-0 hover:bg-ink-50">
                    <input
                      type="checkbox"
                      checked={selected.includes(lead.id)}
                      onChange={(event) => setSelected((prev) => (event.target.checked ? [...prev, lead.id] : prev.filter((id) => id !== lead.id)))}
                    />
                    <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-800">{lead.name}</span>
                    <span className="text-[11px] text-ink-400">{lead.city ?? '—'} · {lead.stage}</span>
                  </label>
                ))
              )}
            </div>
            <p className="mt-1 text-[11px] text-ink-400">Leads without a published address are skipped at send time and reported as skipped, not failed silently.</p>
          </div>
        </div>
      </Modal>
    </div>
  );
}
