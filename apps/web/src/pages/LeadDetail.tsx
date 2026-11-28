import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, ExternalLink, Globe2, Mail, MapPin, Phone, Plus, Send, Sparkles, Star, Wand2 } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatCurrency, formatDate, formatNumber, relativeTime, scoreTone, signalLabel } from '@/lib/utils';
import { Badge, Button, Card, CardHeader, EmptyState, ErrorState, Input, Label, Modal, Progress, Select, Skeleton, Textarea, useToast } from '@/components/ui';

type Lead = {
  id: string;
  businessId: string;
  name: string;
  industry: string | null;
  category: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  website: string | null;
  websiteStatus: string;
  phone: string | null;
  email: string | null;
  rating: number | null;
  reviewCount: number | null;
  lat: number | null;
  lng: number | null;
  source: string;
  lastVerifiedAt: string | null;
  score: number | null;
  scoreHistory: { score: number; category: string; components: { components?: Record<string, number>; weighted?: Record<string, number> }; reasoning: string[]; confidence: number; at: string }[];
  stage: { id: string; key: string; name: string; color: string };
  stages: { id: string; key: string; name: string; color: string }[];
  tags: string[];
  notes: string;
  valueInPaise: number;
  ownerId: string | null;
  members: { id: string; name: string; membershipId: string }[];
  signals: { id: string; type: string; description: string; confidence: number; relevance: number; sourceUrl: string | null; evidence: Record<string, unknown> }[];
  contacts: { id: string; name: string | null; role: string | null; email: string | null; emailStatus: string; phone: string | null; source: string; sourceUrl: string | null; confidence: number }[];
  analysis: null | { url: string; reachable: boolean; qualityScore: number; httpStatus: number | null; createdAt: string; issues: { severity?: string; detail?: string; code?: string }[]; technologies: string[] };
  activities: { id: string; type: string; body: string; at: string; meta: Record<string, unknown> }[];
  tasks: { id: string; title: string; dueAt: string | null; status: string; priority: string }[];
  createdAt: string;
};

const COMPONENT_LABELS: Record<string, string> = {
  icp: 'ICP fit',
  signals: 'Buying signals',
  opportunity: 'Opportunity',
  contact: 'Contact quality',
  confidence: 'Data confidence',
};

export default function LeadDetailPage() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [tagInput, setTagInput] = useState('');
  const [taskOpen, setTaskOpen] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const [pitchOpen, setPitchOpen] = useState(false);
  const [pitchChannel, setPitchChannel] = useState('EMAIL');
  const [pitch, setPitch] = useState<{ subject?: string; body: string; model: string; signalsUsed?: string[] } | null>(null);

  const lead = useQuery({
    queryKey: ['lead', id],
    queryFn: () => api<Lead>(`/leads/${id}`),
    enabled: !!id,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['lead', id] });
    void queryClient.invalidateQueries({ queryKey: ['leads'] });
    void queryClient.invalidateQueries({ queryKey: ['pipeline'] });
    void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };

  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api(`/leads/${id}`, { method: 'PATCH', body }),
    onSuccess: () => invalidate(),
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Update failed', description: error.message }),
  });

  const addNote = useMutation({
    mutationFn: () => api(`/leads/${id}/activities`, { method: 'POST', body: { type: 'NOTE', body: note.trim() } }),
    onSuccess: () => {
      setNote('');
      invalidate();
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not log that note', description: error.message }),
  });

  const addTask = useMutation({
    mutationFn: () => api(`/leads/${id}/tasks`, { method: 'POST', body: { title: taskTitle.trim(), dueAt: taskDue || null } }),
    onSuccess: () => {
      setTaskOpen(false);
      setTaskTitle('');
      setTaskDue('');
      invalidate();
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not create the task', description: error.message }),
  });

  const completeTask = useMutation({
    mutationFn: (taskId: string) => api(`/tasks/${taskId}`, { method: 'PATCH', body: { status: 'DONE' } }),
    onSuccess: () => invalidate(),
  });

  const generate = useMutation({
    mutationFn: () => api<{ subject?: string; body: string; model: string; signalsUsed?: string[] }>('/pitch', { method: 'POST', body: { businessId: lead.data?.businessId, channel: pitchChannel, tone: 'PROFESSIONAL' } }),
    onSuccess: (result) => setPitch(result),
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not draft the pitch', description: error.message }),
  });

  if (lead.isLoading) return <div className="space-y-4"><Skeleton className="h-8 w-64" /><Skeleton className="h-32" /><Skeleton className="h-72" /></div>;
  if (lead.error || !lead.data) return <ErrorState message={(lead.error as Error)?.message ?? 'Lead unavailable'} onRetry={() => lead.refetch()} />;

  const data = lead.data;
  const tone = scoreTone(data.score);
  const latest = data.scoreHistory[0];
  const components = latest?.components?.components ?? {};
  const weighted = latest?.components?.weighted ?? {};

  return (
    <div>
      <Link to="/leads" className="mb-3 inline-flex items-center gap-1.5 text-[12.5px] font-medium text-ink-500 hover:text-ink-800">
        <ArrowLeft className="h-3.5 w-3.5" /> All leads
      </Link>

      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[22px] font-semibold tracking-tight text-ink-900">{data.name}</h1>
            <span className={cn('inline-flex h-7 min-w-7 items-center justify-center rounded-md border px-2 text-[12px] font-semibold', tone.className)}>{data.score ?? '—'} · {tone.label}</span>
          </div>
          <p className="mt-1 text-[13px] text-ink-500">
            {[data.category ?? data.industry, data.city, data.state].filter(Boolean).join(' · ') || 'No location data'} · source {data.source}
            {data.lastVerifiedAt ? ` · verified ${relativeTime(data.lastVerifiedAt)}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={data.stage.key}
            onChange={(event) => patch.mutate({ stageKey: event.target.value })}
            className="h-9 w-[150px] py-0 text-[12.5px]"
          >
            {data.stages.map((stage) => <option key={stage.id} value={stage.key}>{stage.name}</option>)}
          </Select>
          <Button variant="secondary" onClick={() => setPitchOpen(true)}>
            <Wand2 className="h-4 w-4" /> Draft outreach
          </Button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card>
            <CardHeader title="Why this lead scores what it scores" subtitle={latest ? `Confidence ${Math.round(latest.confidence * 100)}% · scored ${relativeTime(latest.at)}` : 'Not scored yet'} />
            {!latest ? (
              <p className="px-5 py-6 text-[13px] text-ink-500">No score has been computed for this business yet.</p>
            ) : (
              <div className="grid gap-4 px-5 py-4 sm:grid-cols-2">
                <div className="space-y-2">
                  {Object.entries(COMPONENT_LABELS).map(([key, label]) => {
                    // Components are already 0-100; weighted values are points out of 100.
                    const value = Math.round(components[key] ?? 0);
                    const points = weighted[key];
                    return (
                      <div key={key}>
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="text-ink-600">{label}{points !== undefined ? <span className="text-ink-400"> · {Math.round(points)} pts</span> : null}</span>
                          <span className="font-medium tabular-nums text-ink-800">{value}</span>
                        </div>
                        <Progress value={value} className="mt-1" tone={key === 'signals' ? 'accent' : 'ink'} />
                      </div>
                    );
                  })}
                </div>
                <ul className="space-y-1.5 border-l border-ink-100 pl-4 text-[12px] leading-snug text-ink-600">
                  {latest.reasoning.map((line) => <li key={line}>· {line}</li>)}
                </ul>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader
              title="Buying signals"
              subtitle="Only what was observed on the served website or provided by a source"
              action={<Badge tone={data.signals.length > 0 ? 'accent' : 'neutral'}>{data.signals.length} detected</Badge>}
            />
            {data.signals.length === 0 ? (
              <EmptyState icon={<Sparkles className="h-4 w-4" />} title="No signals recorded" description="Signals appear after a website analysis or when a provider reports them. Run an analysis from the lead's profile." className="py-7" />
            ) : (
              <div className="divide-y divide-ink-100">
                {data.signals.map((signal) => (
                  <div key={signal.id} className="px-5 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[13px] font-medium text-ink-900">{signalLabel(signal.type)}</p>
                      <div className="flex items-center gap-1.5">
                        <Badge tone="neutral">{Math.round(signal.confidence * 100)}% confidence</Badge>
                        <Badge tone="neutral">relevance {Math.round(signal.relevance * 100)}</Badge>
                      </div>
                    </div>
                    <p className="mt-0.5 text-[12.5px] leading-snug text-ink-600">{signal.description}</p>
                    {signal.sourceUrl ? (
                      <a href={signal.sourceUrl} target="_blank" rel="noreferrer noopener" className="mt-1 inline-flex items-center gap-1 text-[11.5px] text-accent-700 hover:underline">
                        Evidence <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card>
            <CardHeader
              title="Activity"
              subtitle={`${data.activities.length} entries · newest first`}
              action={
                <Button size="sm" variant="secondary" onClick={() => setTaskOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> Task
                </Button>
              }
            />
            <div className="px-5 py-3">
              <div className="flex gap-2">
                <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="Log a call, a reply or a next step…" className="min-h-[62px] text-[12.5px]" />
                <Button size="sm" loading={addNote.isPending} disabled={note.trim().length < 2} onClick={() => addNote.mutate()}>Log</Button>
              </div>
            </div>
            {data.activities.length === 0 ? (
              <p className="px-5 pb-5 text-[12.5px] text-ink-400">No activity logged yet.</p>
            ) : (
              <div className="divide-y divide-ink-100">
                {data.activities.map((activity) => (
                  <div key={activity.id} className="flex items-start gap-2.5 px-5 py-2.5">
                    <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-ink-300" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[12.5px] leading-snug text-ink-800">{activity.body}</p>
                      <p className="mt-0.5 text-[11px] text-ink-400">{activity.type.toLowerCase().replace(/_/g, ' ')} · {relativeTime(activity.at)}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title="Notes" subtitle="Internal, visible to everyone in this workspace" />
            <div className="px-5 py-4">
              <Textarea defaultValue={data.notes} onBlur={(event) => event.target.value !== data.notes && patch.mutate({ notes: event.target.value })} placeholder="Context, objections, qualification notes…" />
              <p className="mt-1 text-[11px] text-ink-400">Saved when you click away.</p>
            </div>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Company" />
            <div className="space-y-2 px-5 py-4 text-[12.5px] text-ink-600">
              {data.address ? <p className="flex items-start gap-2"><MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-400" /> {data.address}</p> : null}
              {data.phone ? <p className="flex items-center gap-2"><Phone className="h-3.5 w-3.5 text-ink-400" /> {data.phone}</p> : null}
              {data.email ? <p className="flex items-center gap-2"><Mail className="h-3.5 w-3.5 text-ink-400" /> {data.email}</p> : null}
              {data.website ? (
                <a href={data.website} target="_blank" rel="noreferrer noopener" className="flex items-center gap-2 text-accent-700 hover:underline">
                  <Globe2 className="h-3.5 w-3.5" /> {data.website.replace(/^https?:\/\//, '')} <ExternalLink className="h-3 w-3" />
                </a>
              ) : (
                <p className="flex items-center gap-2 text-ink-500"><Globe2 className="h-3.5 w-3.5 text-ink-400" /> No website</p>
              )}
              <p className="flex items-center gap-2"><Star className="h-3.5 w-3.5 text-ink-400" /> {data.rating ? `${data.rating} from ${formatNumber(data.reviewCount ?? 0)} reviews` : 'No reviews recorded'}</p>
              <p className="text-[11.5px] text-ink-400">Added {formatDate(data.createdAt)}</p>
            </div>
          </Card>

          <Card>
            <CardHeader title="Deal" />
            <div className="space-y-3 px-5 py-4">
              <div>
                <Label>Value (₹)</Label>
                <Input
                  type="number"
                  min={0}
                  defaultValue={data.valueInPaise / 100}
                  onBlur={(event) => {
                    const next = Math.max(0, Math.round(Number(event.target.value) * 100));
                    if (next !== data.valueInPaise) patch.mutate({ valueInPaise: next });
                  }}
                />
                <p className="mt-1 text-[11px] text-ink-400">Tracked as {formatCurrency(data.valueInPaise)}</p>
              </div>
              <div>
                <Label>Owner</Label>
                <Select value={data.ownerId ?? ''} onChange={(event) => patch.mutate({ ownerId: event.target.value || null })}>
                  <option value="">Unassigned</option>
                  {data.members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
                </Select>
              </div>
              <div>
                <Label>Tags</Label>
                <div className="mb-1.5 flex flex-wrap gap-1">
                  {data.tags.map((tag) => (
                    <button
                      key={tag}
                      onClick={() => patch.mutate({ tags: data.tags.filter((value) => value !== tag) })}
                      className="rounded border border-ink-200 px-1.5 py-0.5 text-[11px] text-ink-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                      title="Remove tag"
                    >
                      {tag} ×
                    </button>
                  ))}
                </div>
                <Input
                  value={tagInput}
                  onChange={(event) => setTagInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && tagInput.trim()) {
                      patch.mutate({ tags: [...new Set([...data.tags, tagInput.trim().slice(0, 40)])].slice(0, 20) });
                      setTagInput('');
                    }
                  }}
                  placeholder="Add a tag and press Enter"
                  className="h-8 text-[12px]"
                />
              </div>
            </div>
          </Card>

          <Card>
            <CardHeader title="Contacts" subtitle={data.contacts.length > 0 ? 'Published addresses only' : undefined} />
            {data.contacts.length === 0 ? (
              <p className="px-5 py-5 text-[12.5px] text-ink-400">No contacts found. Run enrichment to search public pages.</p>
            ) : (
              <div className="divide-y divide-ink-100">
                {data.contacts.map((contact) => (
                  <div key={contact.id} className="px-5 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[12.5px] font-medium text-ink-900">{contact.name ?? 'Unnamed'}</p>
                      <Badge tone={contact.emailStatus === 'VERIFIED' ? 'success' : 'neutral'}>{contact.emailStatus.toLowerCase().replace(/_/g, ' ')}</Badge>
                    </div>
                    <p className="text-[11.5px] text-ink-500">{contact.role ?? 'Role unknown'}</p>
                    {contact.email ? <p className="mt-0.5 truncate text-[11.5px] text-ink-700">{contact.email}</p> : null}
                    {contact.phone ? <p className="text-[11.5px] text-ink-700">{contact.phone}</p> : null}
                    <p className="mt-0.5 text-[10.5px] text-ink-400">via {contact.source} · {Math.round(contact.confidence * 100)}% confidence</p>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title="Open tasks" action={<Button size="sm" variant="ghost" onClick={() => setTaskOpen(true)}><Plus className="h-3.5 w-3.5" /></Button>} />
            {data.tasks.filter((task) => task.status === 'OPEN').length === 0 ? (
              <p className="px-5 py-4 text-[12.5px] text-ink-400">No open tasks.</p>
            ) : (
              <div className="divide-y divide-ink-100">
                {data.tasks.filter((task) => task.status === 'OPEN').map((task) => (
                  <div key={task.id} className="flex items-start gap-2 px-5 py-2.5">
                    <button onClick={() => completeTask.mutate(task.id)} aria-label="Complete task" className="mt-0.5 text-ink-300 hover:text-emerald-600">
                      <CheckCircle2 className="h-4 w-4" />
                    </button>
                    <div>
                      <p className="text-[12.5px] text-ink-800">{task.title}</p>
                      <p className="text-[11px] text-ink-400">{task.dueAt ? `due ${formatDate(task.dueAt)}` : 'no due date'} · {task.priority.toLowerCase()}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>

      {data.analysis ? (
        <Card className="mt-4">
          <CardHeader title="Website analysis" subtitle={`${data.analysis.url} · checked ${relativeTime(data.analysis.createdAt)}`} action={<Badge tone={data.analysis.reachable ? 'success' : 'danger'}>{data.analysis.reachable ? `HTTP ${data.analysis.httpStatus}` : 'unreachable'}</Badge>} />
          <div className="grid gap-4 px-5 py-4 sm:grid-cols-2">
            <div>
              <p className="text-[12px] text-ink-500">Quality score</p>
              <p className="text-[20px] font-semibold text-ink-900">{data.analysis.qualityScore}/100</p>
              <Progress value={data.analysis.qualityScore} className="mt-1.5" />
              {data.analysis.technologies.length > 0 ? (
                <p className="mt-3 text-[11.5px] text-ink-500">Detected: {data.analysis.technologies.join(', ')}</p>
              ) : null}
            </div>
            <ul className="space-y-1 text-[12px] text-ink-600">
              {data.analysis.issues.length === 0 ? <li>No issues detected in the served HTML.</li> : data.analysis.issues.slice(0, 8).map((issue, index) => (
                <li key={index}>· {issue.detail ?? issue.code} {issue.severity ? <span className="text-ink-400">({issue.severity.toLowerCase()})</span> : null}</li>
              ))}
            </ul>
          </div>
        </Card>
      ) : null}

      <Modal
        open={pitchOpen}
        onClose={() => setPitchOpen(false)}
        title="Draft outreach"
        description="Grounded in this lead's signals, website findings and contacts."
        width="lg"
        footer={
          <>
            <Select value={pitchChannel} onChange={(event) => setPitchChannel(event.target.value)} className="mr-auto h-8 w-[140px] py-0 text-[12px]">
              <option value="EMAIL">Email</option>
              <option value="WHATSAPP">WhatsApp</option>
              <option value="LINKEDIN">LinkedIn</option>
            </Select>
            <Button variant="secondary" onClick={() => setPitchOpen(false)}>Close</Button>
            <Button loading={generate.isPending} onClick={() => generate.mutate()}><Send className="h-4 w-4" /> Generate · 1 credit</Button>
          </>
        }
      >
        {pitch ? (
          <div className="space-y-2">
            {pitch.subject ? <p className="text-[13px] font-medium text-ink-900">{pitch.subject}</p> : null}
            <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink-700">{pitch.body}</p>
            <p className="text-[11px] text-ink-400">Model: {pitch.model}</p>
          </div>
        ) : (
          <p className="text-[12.5px] text-ink-500">Choose a channel and generate. The draft references only facts stored for this business.</p>
        )}
      </Modal>

      <Modal
        open={taskOpen}
        onClose={() => setTaskOpen(false)}
        title="New task"
        footer={
          <>
            <Button variant="secondary" onClick={() => setTaskOpen(false)}>Cancel</Button>
            <Button loading={addTask.isPending} disabled={taskTitle.trim().length < 2} onClick={() => addTask.mutate()}>Create task</Button>
          </>
        }
      >
        <div className="space-y-3">
          <div><Label>Title</Label><Input value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} placeholder="Follow up about their booking flow" /></div>
          <div><Label hint="optional">Due date</Label><Input type="date" value={taskDue} onChange={(event) => setTaskDue(event.target.value)} /></div>
        </div>
      </Modal>
    </div>
  );
}
