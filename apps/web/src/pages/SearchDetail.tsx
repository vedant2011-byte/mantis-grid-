import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download, ExternalLink, RefreshCw, Square, Target } from 'lucide-react';
import { api, downloadExport } from '@/lib/api';
import { cn, formatDate, formatNumber, relativeTime, scoreTone, signalLabel } from '@/lib/utils';
import { Badge, Button, buttonClass, Card, CardHeader, ErrorState, Progress, Select, Skeleton, useToast } from '@/components/ui';
import { BusinessPeek } from '@/components/BusinessPeek';

type SearchResult = {
  id: string;
  name: string;
  industry: string | null;
  category: string | null;
  city: string | null;
  address: string | null;
  website: string | null;
  websiteStatus: string;
  phone: string | null;
  email: string | null;
  rating: number | null;
  reviewCount: number | null;
  score: number | null;
  saved: boolean;
  source: string;
  signals: { type: string; description: string; confidence: number }[];
  analysis: null | { reachable: boolean; qualityScore: number; httpStatus: number | null; createdAt: string; issues: unknown[] };
  contacts: { id: string; name: string | null; email: string | null; emailStatus: string }[];
};

type SearchDetail = {
  search: {
    id: string;
    prompt: string;
    status: string;
    spec: { limit: number; industry: string; websiteStatus: string; location: { city: string | null } };
    plan: { queries?: { term: string; location: string; limit: number }[]; strategy?: string[] };
    estimatedCredits: number;
    actualCredits: number;
    resultCount: number;
    providerSummary?: { provider: string; found: number; ms: number; error: string | null }[];
    parserSource: string;
    error: string | null;
    createdAt: string;
    completedAt: string | null;
  };
  job: null | { id: string; status: string; progress: number; stage: string; lastError: string | null };
  total: number;
  results: SearchResult[];
};

export default function SearchDetailPage() {
  const { searchId = '' } = useParams();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [minScore, setMinScore] = useState('');
  const [websiteStatus, setWebsiteStatus] = useState('');
  const [signal, setSignal] = useState('');
  const [sort, setSort] = useState('score');
  const [peek, setPeek] = useState<string | null>(null);
  const [live, setLive] = useState<{ progress: number; stage: string; status: string; resultCount: number } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);

  const queryKey = ['search', searchId, minScore, websiteStatus, signal, sort];
  const detail = useQuery({
    queryKey,
    queryFn: () => {
      const params = new URLSearchParams({ pageSize: '100', sort });
      if (minScore) params.set('minScore', minScore);
      if (websiteStatus) params.set('websiteStatus', websiteStatus);
      if (signal) params.set('signal', signal);
      return api<SearchDetail>(`/searches/${searchId}?${params.toString()}`);
    },
    enabled: !!searchId,
    refetchInterval: (query) => {
      const status = query.state.data?.search.status;
      return status === 'QUEUED' || status === 'RUNNING' || status === 'PLANNING' ? 3000 : false;
    },
  });

  const status = detail.data?.search.status;
  useEffect(() => {
    if (!searchId || !status || ['COMPLETED', 'FAILED', 'CANCELED', 'AWAITING_CONFIRMATION'].includes(status)) return;
    const source = new EventSource(`/api/searches/${searchId}/events`);
    source.addEventListener('progress', (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as { progress: number; stage: string; status: string; resultCount: number };
      setLive(payload);
      if (['COMPLETED', 'FAILED', 'CANCELED'].includes(payload.status)) {
        source.close();
        void queryClient.invalidateQueries({ queryKey: ['search', searchId] });
        void queryClient.invalidateQueries({ queryKey: ['searches'] });
        void queryClient.invalidateQueries({ queryKey: ['session'] });
      }
    });
    source.onerror = () => source.close();
    return () => source.close();
  }, [searchId, status, queryClient]);

  const save = useMutation({
    mutationFn: (businessId: string) => api<{ created: boolean }>('/leads/save', { method: 'POST', body: { businessId } }),
    onSuccess: () => {
      toast.push({ tone: 'success', title: 'Saved to pipeline' });
      void queryClient.invalidateQueries({ queryKey: ['search', searchId] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not save', description: error.message }),
  });

  const bulkSave = useMutation({
    mutationFn: () => api<{ created: number; existing: number }>('/leads/save-bulk', { method: 'POST', body: { businessIds: selected } }),
    onSuccess: (result) => {
      toast.push({ tone: 'success', title: `${result.created} leads saved`, description: `${result.existing} were already in your pipeline.` });
      setSelected([]);
      void queryClient.invalidateQueries({ queryKey: ['search', searchId] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Bulk save failed', description: error.message }),
  });

  const cancel = useMutation({
    mutationFn: () => api(`/searches/${searchId}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      toast.push({ tone: 'info', title: 'Search cancelled' });
      void queryClient.invalidateQueries({ queryKey: ['search', searchId] });
    },
  });

  const retry = useMutation({
    mutationFn: () => api(`/searches/${searchId}/retry`, { method: 'POST' }),
    onSuccess: () => {
      toast.push({ tone: 'info', title: 'Search re-queued' });
      void queryClient.invalidateQueries({ queryKey: ['search', searchId] });
    },
  });

  if (detail.isLoading) {
    return <div className="space-y-4"><Skeleton className="h-8 w-72" /><Skeleton className="h-24" /><Skeleton className="h-[420px]" /></div>;
  }
  if (detail.error || !detail.data) return <ErrorState message={(detail.error as Error)?.message ?? 'Search unavailable'} onRetry={() => detail.refetch()} />;

  const { search, job, results, total } = detail.data;
  const running = ['QUEUED', 'RUNNING', 'PLANNING'].includes(search.status);
  const foundByProviders = (search.providerSummary ?? []).reduce((sum, entry) => sum + (entry.found ?? 0), 0);
  const progress = live?.progress ?? job?.progress ?? (search.status === 'COMPLETED' ? 100 : 0);
  const stage = live?.stage ?? job?.stage ?? 'queued';
  const resultCount = live?.resultCount ?? search.resultCount;

  return (
    <div>
      <Link to="/find-leads" className="mb-3 inline-flex items-center gap-1.5 text-[12.5px] font-medium text-ink-500 hover:text-ink-800">
        <ArrowLeft className="h-3.5 w-3.5" /> All searches
      </Link>

      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="max-w-3xl text-[20px] font-semibold leading-snug tracking-tight text-ink-900">{search.prompt}</h1>
          <p className="mt-1 text-[12.5px] text-ink-500">
            {formatDate(search.createdAt, true)} · parsed by {search.parserSource === 'ai' ? 'Gemini' : 'deterministic parser'} · {search.actualCredits} credits used
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={search.status === 'COMPLETED' ? 'success' : search.status === 'FAILED' ? 'danger' : search.status === 'CANCELED' ? 'warning' : 'info'} dot>
            {search.status.toLowerCase().replace(/_/g, ' ')}
          </Badge>
          {running ? (
            <Button size="sm" variant="secondary" loading={cancel.isPending} onClick={() => cancel.mutate()}>
              <Square className="h-3.5 w-3.5" /> Cancel
            </Button>
          ) : null}
          {search.status === 'FAILED' ? (
            <Button size="sm" variant="secondary" loading={retry.isPending} onClick={() => retry.mutate()}>
              <RefreshCw className="h-3.5 w-3.5" /> Retry
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            disabled={results.length === 0}
            onClick={() => downloadExport(`/export?format=csv&searchId=${search.id}`, 'mantis-grid-search.csv').catch((error: Error) => toast.push({ tone: 'error', title: 'Export failed', description: error.message }))}
          >
            <Download className="h-3.5 w-3.5" /> Export CSV
          </Button>
        </div>
      </div>

      {running || search.status === 'FAILED' ? (
        <Card className="mb-4">
          <div className="px-5 py-4">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[13px] font-medium text-ink-900">
                {search.status === 'FAILED' ? 'Search failed' : `Running · ${stage.replace(/_/g, ' ')}`}
              </p>
              <p className="text-[12px] text-ink-500">{resultCount} results · {progress}%</p>
            </div>
            <Progress value={progress} className="mt-2" tone={search.status === 'FAILED' ? 'amber' : 'accent'} />
            {search.error || job?.lastError ? (
              <p className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-800">{search.error ?? job?.lastError}</p>
            ) : null}
            <p className="mt-2 text-[11.5px] text-ink-400">Progress streams from the worker lease, not a simulated timer.</p>
          </div>
        </Card>
      ) : null}

      <Card>
        <CardHeader
          title={`${formatNumber(total)} results`}
          subtitle="Ranked by the explainable score. Open a business to see evidence, analysis and contacts."
          action={
            selected.length > 0 ? (
              <div className="flex items-center gap-2">
                <span className="text-[12px] text-ink-500">{selected.length} selected</span>
                <Button size="sm" loading={bulkSave.isPending} onClick={() => bulkSave.mutate()}>Save selected</Button>
              </div>
            ) : null
          }
        />
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-5 py-2.5">
          <Select value={minScore} onChange={(event) => setMinScore(event.target.value)} className="h-8 w-[132px] py-0 text-[12px]">
            <option value="">Any score</option>
            <option value="75">75+ (hot)</option>
            <option value="55">55+ (warm)</option>
            <option value="35">35+ (cool)</option>
          </Select>
          <Select value={websiteStatus} onChange={(event) => setWebsiteStatus(event.target.value)} className="h-8 w-[150px] py-0 text-[12px]">
            <option value="">Any website</option>
            <option value="MISSING">No website</option>
            <option value="BROKEN">Broken</option>
            <option value="PRESENT">Has website</option>
          </Select>
          <Select value={signal} onChange={(event) => setSignal(event.target.value)} className="h-8 w-[170px] py-0 text-[12px]">
            <option value="">Any signal</option>
            {['NO_WEBSITE', 'BROKEN_WEBSITE', 'POOR_WEBSITE', 'NO_SSL', 'NOT_MOBILE_FRIENDLY', 'NO_ANALYTICS', 'NO_ONLINE_BOOKING'].map((type) => (
              <option key={type} value={type}>{signalLabel(type)}</option>
            ))}
          </Select>
          <Select value={sort} onChange={(event) => setSort(event.target.value)} className="h-8 w-[130px] py-0 text-[12px]">
            <option value="score">Best score</option>
            <option value="recent">Most recent</option>
            <option value="name">Name</option>
          </Select>
          {results.length > 0 ? (
            <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-[12px] text-ink-500">
              <input
                type="checkbox"
                checked={selected.length === results.length}
                onChange={(event) => setSelected(event.target.checked ? results.map((row) => row.id) : [])}
              />
              Select all on page
            </label>
          ) : null}
        </div>

        {results.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <Target className="mx-auto mb-2 h-5 w-5 text-ink-300" />
            <p className="max-w-md mx-auto text-[13px] text-ink-500">
              {running
                ? 'Results will appear as the worker saves them.'
                : minScore || websiteStatus || signal
                  ? 'No results match these filters.'
                  : foundByProviders > 0
                    ? `Providers returned ${foundByProviders} candidate${foundByProviders === 1 ? '' : 's'}, but none could be verified against this brief — for example when the provider reports no website data. No credits were charged for filtered candidates.`
                    : 'No live candidates were returned by the configured providers. No credits were charged.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th className="w-8" />
                  <th>Business</th>
                  <th className="w-20">Score</th>
                  <th>Signals</th>
                  <th className="w-32">Website</th>
                  <th className="w-28">Contacts</th>
                  <th className="w-28" />
                </tr>
              </thead>
              <tbody>
                {results.map((row) => {
                  const tone = scoreTone(row.score);
                  return (
                    <tr key={row.id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selected.includes(row.id)}
                          onChange={(event) => setSelected((prev) => (event.target.checked ? [...prev, row.id] : prev.filter((id) => id !== row.id)))}
                        />
                      </td>
                      <td>
                        <button className="text-left" onClick={() => setPeek(row.id)}>
                          <span className="block text-[13px] font-medium text-ink-900 hover:text-accent-700">{row.name}</span>
                          <span className="block text-[11.5px] text-ink-500">
                            {[row.category ?? row.industry, row.city].filter(Boolean).join(' · ') || '—'}
                            {row.rating ? ` · ${row.rating}★ (${row.reviewCount ?? 0})` : ''}
                          </span>
                        </button>
                        {row.phone ? <span className="mt-0.5 block text-[11px] text-ink-400">{row.phone}</span> : null}
                      </td>
                      <td>
                        <span className={cn('inline-flex h-7 min-w-7 items-center justify-center rounded-md border px-1.5 text-[11.5px] font-semibold', tone.className)}>
                          {row.score ?? '—'}
                        </span>
                      </td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          {row.signals.slice(0, 3).map((s) => (
                            <Badge key={s.type} tone="neutral" className="text-[10.5px]">{signalLabel(s.type)}</Badge>
                          ))}
                          {row.signals.length > 3 ? <Badge tone="neutral" className="text-[10.5px]">+{row.signals.length - 3}</Badge> : null}
                          {row.signals.length === 0 ? <span className="text-[11.5px] text-ink-400">none</span> : null}
                        </div>
                      </td>
                      <td>
                        <span className="text-[11.5px] text-ink-600">
                          {row.websiteStatus === 'MISSING' ? 'None' : row.websiteStatus.toLowerCase()}
                          {row.analysis ? ` · ${row.analysis.qualityScore}/100` : ''}
                        </span>
                        {row.website ? (
                          <a href={row.website} target="_blank" rel="noreferrer noopener" className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-accent-700 hover:underline">
                            {row.website.replace(/^https?:\/\//, '').slice(0, 24)} <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                          </a>
                        ) : null}
                      </td>
                      <td>
                        <span className="text-[11.5px] text-ink-600">
                          {row.contacts.length > 0 ? `${row.contacts.length} found` : '—'}
                        </span>
                      </td>
                      <td className="text-right">
                        {row.saved ? (
                          <span className="text-[11.5px] font-medium text-emerald-700">Saved</span>
                        ) : (
                          <Button size="sm" variant="secondary" onClick={() => save.mutate(row.id)} loading={save.isPending && save.variables === row.id}>
                            Save
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {(search.providerSummary ?? []).length > 0 ? (
        <div className="mt-3 rounded-md border border-ink-150 bg-white px-4 py-2.5">
          <p className="text-[11px] font-medium uppercase tracking-wide text-ink-400">Providers</p>
          <ul className="mt-1 space-y-0.5">
            {(search.providerSummary ?? []).map((entry, index) => (
              <li key={`${entry.provider}-${index}`} className="text-[11.5px] text-ink-500">
                <span className="font-medium text-ink-700">{entry.provider}</span>{' · '}
                {entry.found} found · {(entry.ms / 1000).toFixed(1)}s
                {entry.error ? <span className="text-rose-700"> · {entry.error}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-3 text-[11.5px] text-ink-400">
        <span>Source: live providers and imports. Each row keeps its provider name in the profile drawer.</span>
        <Link to="/map" className={cn(buttonClass('ghost', 'sm'), 'ml-auto')}>See results on the map</Link>
      </div>

      <BusinessPeek
        businessId={peek}
        open={!!peek}
        onClose={() => setPeek(null)}
        onChanged={() => void queryClient.invalidateQueries({ queryKey: ['search', searchId] })}
      />
    </div>
  );
}
