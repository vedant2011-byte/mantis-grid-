import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ExternalLink, Globe2, Mail, MapPin, Phone, Sparkles, Wand2 } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatNumber, relativeTime, scoreTone, signalLabel } from '@/lib/utils';
import { Badge, Button, EmptyState, ErrorState, Modal, Progress, Select, Spinner, useToast } from './ui';

type Profile = {
  id: string;
  name: string;
  industry: string | null;
  category: string | null;
  city: string | null;
  state: string | null;
  address: string | null;
  website: string | null;
  websiteStatus: string;
  phone: string | null;
  email: string | null;
  rating: number | null;
  reviewCount: number | null;
  source: string;
  confidence: number;
  signals: { id: string; type: string; description: string; confidence: number; relevance: number }[];
  score: null | {
    score: number;
    category: string;
    confidence: number;
    components: { components?: Record<string, number>; weighted?: Record<string, number> };
    reasoning: string[];
  };
  analysis: null | {
    url: string;
    reachable: boolean;
    qualityScore: number;
    httpStatus: number | null;
    createdAt: string;
    issues: { code?: string; severity?: string; detail?: string }[];
  };
  contacts: { id: string; name: string | null; role: string | null; email: string | null; emailStatus: string; phone: string | null; source: string; confidence: number }[];
  savedLead: null | { id: string; stage: { name: string } };
};

export function BusinessPeek({
  businessId,
  open,
  onClose,
  onChanged,
}: {
  businessId: string | null;
  open: boolean;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [pitchChannel, setPitchChannel] = useState('EMAIL');
  const [pitch, setPitch] = useState<{ subject?: string; body: string; model: string } | null>(null);

  const profile = useQuery({
    queryKey: ['business', businessId],
    queryFn: () => api<Profile>(`/businesses/${businessId}`),
    enabled: open && !!businessId,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['business', businessId] });
    void queryClient.invalidateQueries({ queryKey: ['search'] });
    onChanged?.();
  };

  const save = useMutation({
    mutationFn: () => api<{ id: string; created: boolean }>('/leads/save', { method: 'POST', body: { businessId } }),
    onSuccess: (result) => {
      toast.push({ tone: 'success', title: result.created ? 'Lead saved to pipeline' : 'Already in your pipeline' });
      invalidate();
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not save lead', description: error.message }),
  });

  const analyze = useMutation({
    mutationFn: () => api<{ creditsCharged: number; analysis: { qualityScore: number } }>(`/businesses/${businessId}/analyze`, { method: 'POST' }),
    onSuccess: (result) => {
      toast.push({ tone: 'success', title: `Website analysed · quality ${result.analysis.qualityScore}/100`, description: `${result.creditsCharged} credits charged.` });
      invalidate();
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Analysis failed', description: error.message }),
  });

  const enrich = useMutation({
    mutationFn: (level: string) => api<{ creditsCharged: number; contactsFound: number }>(`/businesses/${businessId}/enrich`, { method: 'POST', body: { level } }),
    onSuccess: (result) => {
      toast.push({ tone: 'success', title: `${result.contactsFound} contact(s) found`, description: `${result.creditsCharged} credits charged.` });
      invalidate();
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Enrichment failed', description: error.message }),
  });

  const generate = useMutation({
    mutationFn: () => api<{ subject?: string; body: string; model: string }>('/pitch', { method: 'POST', body: { businessId, channel: pitchChannel, tone: 'PROFESSIONAL' } }),
    onSuccess: (result) => setPitch(result),
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not draft a pitch', description: error.message }),
  });

  const data = profile.data;
  const tone = scoreTone(data?.score?.score);

  return (
    <Modal open={open} onClose={onClose} title={data?.name ?? 'Business profile'} description={data ? `${[data.industry, data.city].filter(Boolean).join(' · ') || 'No category'} · source ${data.source}` : undefined} width="lg">
      {profile.isLoading ? (
        <div className="flex items-center gap-2 py-8 text-[13px] text-ink-500"><Spinner /> Loading profile</div>
      ) : profile.error ? (
        <ErrorState message={(profile.error as Error).message} onRetry={() => profile.refetch()} />
      ) : !data ? null : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn('flex h-11 w-11 items-center justify-center rounded-lg border text-[15px] font-semibold', tone.className)}>{data.score?.score ?? '—'}</span>
            <div className="min-w-0 flex-1">
              <p className="text-[12.5px] text-ink-500">Lead score · {data.score?.category ?? 'not scored'}</p>
              {data.score ? <Progress value={data.score.score} className="mt-1.5 max-w-[240px]" /> : null}
            </div>
            {data.savedLead ? (
              <Link to={`/leads/${data.savedLead.id}`} className="text-[12.5px] font-medium text-accent-700 hover:underline">
                Open lead · {data.savedLead.stage.name}
              </Link>
            ) : (
              <Button size="sm" loading={save.isPending} onClick={() => save.mutate()}>Save to pipeline</Button>
            )}
          </div>

          <div className="grid gap-2 text-[12.5px] text-ink-600 sm:grid-cols-2">
            {data.address ? <p className="flex items-start gap-2"><MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-400" /> {data.address}</p> : null}
            {data.phone ? <p className="flex items-center gap-2"><Phone className="h-3.5 w-3.5 text-ink-400" /> {data.phone}</p> : null}
            {data.email ? <p className="flex items-center gap-2"><Mail className="h-3.5 w-3.5 text-ink-400" /> {data.email}</p> : null}
            {data.website ? (
              <a href={data.website} target="_blank" rel="noreferrer noopener" className="flex items-center gap-2 text-accent-700 hover:underline">
                <Globe2 className="h-3.5 w-3.5" /> {data.website.replace(/^https?:\/\//, '')} <ExternalLink className="h-3 w-3" />
              </a>
            ) : (
              <p className="flex items-center gap-2">
                <Globe2 className="h-3.5 w-3.5 text-ink-400" />
                {data.websiteStatus === 'UNKNOWN'
                  ? 'Website not reported by this provider'
                  : 'No website on record'}
              </p>
            )}
            <p className="text-ink-500">
              {data.rating ? `${data.rating}★ from ${formatNumber(data.reviewCount ?? 0)} reviews` : 'No review data'} · verified {relativeTime((data as unknown as { lastVerifiedAt?: string }).lastVerifiedAt)}
            </p>
          </div>

          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-[13px] font-semibold text-ink-900">Buying signals</h3>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" loading={analyze.isPending} onClick={() => analyze.mutate()} disabled={!data.website}>
                  Analyse website · 3
                </Button>
                <Button size="sm" variant="secondary" loading={enrich.isPending} onClick={() => enrich.mutate('STANDARD')}>
                  Enrich · 8
                </Button>
                <Button size="sm" variant="ghost" loading={enrich.isPending} onClick={() => enrich.mutate('ADVANCED')}>
                  Advanced · 20
                </Button>
              </div>
            </div>
            {data.signals.length === 0 ? (
              <p className="rounded-lg border border-ink-200 bg-ink-50 px-3 py-2.5 text-[12.5px] text-ink-500">
                No signals recorded yet. Signals are derived only from evidence that was actually observed.
              </p>
            ) : (
              <div className="space-y-2">
                {data.signals.map((signal) => (
                  <div key={signal.id} className="rounded-lg border border-ink-200 px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[12.5px] font-medium text-ink-900">{signalLabel(signal.type)}</p>
                      <Badge tone="neutral">{Math.round(signal.confidence * 100)}% confidence</Badge>
                    </div>
                    <p className="mt-0.5 text-[12px] leading-snug text-ink-500">{signal.description}</p>
                  </div>
                ))}
              </div>
            )}
          </section>

          {data.analysis ? (
            <section>
              <h3 className="mb-2 text-[13px] font-semibold text-ink-900">Website analysis</h3>
              <div className="rounded-lg border border-ink-200 px-3 py-2.5 text-[12.5px] text-ink-600">
                <p>
                  {data.analysis.reachable ? 'Reachable' : 'Unreachable'} · HTTP {data.analysis.httpStatus ?? '—'} · quality {data.analysis.qualityScore}/100 · checked {relativeTime(data.analysis.createdAt)}
                </p>
                {data.analysis.issues.length > 0 ? (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[12px] text-ink-500">
                    {data.analysis.issues.slice(0, 6).map((issue, index) => (
                      <li key={index}>{issue.detail ?? issue.code}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </section>
          ) : null}

          <section>
            <h3 className="mb-2 text-[13px] font-semibold text-ink-900">Contacts</h3>
            {data.contacts.length === 0 ? (
              <p className="text-[12.5px] text-ink-500">No contacts yet. Run enrichment to look for published addresses.</p>
            ) : (
              <div className="divide-y divide-ink-100 rounded-lg border border-ink-200">
                {data.contacts.map((contact) => (
                  <div key={contact.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                    <p className="text-[12.5px] font-medium text-ink-900">{contact.name ?? 'Unnamed contact'}</p>
                    <p className="text-[11.5px] text-ink-500">{contact.role ?? 'Role unknown'}</p>
                    {contact.email ? (
                      <p className="ml-auto text-[12px] text-ink-700">
                        {contact.email} <Badge tone={contact.emailStatus === 'VERIFIED' ? 'success' : 'neutral'}>{contact.emailStatus.toLowerCase().replace('_', ' ')}</Badge>
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-ink-900">Outreach draft</h3>
              <div className="flex items-center gap-2">
                <Select value={pitchChannel} onChange={(event) => setPitchChannel(event.target.value)} className="h-8 w-[130px] py-0 text-[12px]">
                  <option value="EMAIL">Email</option>
                  <option value="WHATSAPP">WhatsApp</option>
                  <option value="LINKEDIN">LinkedIn</option>
                </Select>
                <Button size="sm" loading={generate.isPending} onClick={() => generate.mutate()}>
                  <Wand2 className="h-3.5 w-3.5" /> Draft · 1 credit
                </Button>
              </div>
            </div>
            {pitch ? (
              <div className="rounded-lg border border-ink-200 bg-ink-50/60 px-3 py-2.5">
                {pitch.subject ? <p className="text-[12.5px] font-medium text-ink-900">{pitch.subject}</p> : null}
                <p className="mt-1 whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink-700">{pitch.body}</p>
                <p className="mt-2 text-[11px] text-ink-400">Generated with {pitch.model}</p>
              </div>
            ) : (
              <EmptyState icon={<Sparkles className="h-4 w-4" />} title="No draft yet" description="Pitches use only the signals, website findings and contacts stored for this business." className="py-5" />
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}
