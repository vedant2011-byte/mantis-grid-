import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, FileUp, Loader2, Search, SlidersHorizontal, Sparkles } from 'lucide-react';
import { api } from '@/lib/api';
import { relativeTime } from '@/lib/utils';
import { Badge, Button, Card, CardHeader, ErrorState, Input, Label, PageHeader, Select, Textarea, useToast } from '@/components/ui';

type Spec = {
  industry: string;
  keywords: string[];
  location: { city: string | null; state: string | null; country: string | null; radiusKm: number; lat: number | null; lng: number | null };
  websiteStatus: 'any' | 'missing' | 'present' | 'broken' | 'outdated';
  minReviews: number;
  maxReviews: number | null;
  minRating: number | null;
  buyingSignals: string[];
  businessType: string;
  companySize: string;
  limit: number;
  language: string;
  notes: string;
  ambiguities: string[];
  confidence: number;
};

type Plan = {
  queries: { term: string; location: string; radiusKm: number; limit: number }[];
  filters: Record<string, unknown>;
  estimatedCandidates: number;
  estimatedCredits: number;
  strategy: string[];
};

type PlanResponse = {
  searchId: string;
  spec: Spec;
  plan: Plan;
  parserSource: string;
  warnings: string[];
  estimatedCredits: number;
  balance: number;
};

const SIGNALS = ['NO_WEBSITE', 'BROKEN_WEBSITE', 'POOR_WEBSITE', 'NO_SSL', 'NOT_MOBILE_FRIENDLY', 'NO_ANALYTICS', 'NO_AD_PIXEL', 'NO_ONLINE_BOOKING', 'NO_ONLINE_ORDERING', 'WEAK_SEO'];

const EXAMPLES = [
  'Dental clinics in Pune with no website and at least 20 reviews',
  'Boutique gyms in Bengaluru that are not mobile friendly',
  'Restaurants in Jaipur without online ordering, 50 leads',
  'Interior designers in Hyderabad with a slow or broken website',
];

export default function FindLeadsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [prompt, setPrompt] = useState('');
  const [plan, setPlan] = useState<PlanResponse | null>(null);
  const [spec, setSpec] = useState<Spec | null>(null);
  const [importResult, setImportResult] = useState<{ imported: number; skipped: number; totalRows: number } | null>(null);

  const searches = useQuery({
    queryKey: ['searches'],
    queryFn: () => api<{ searches: { id: string; prompt: string; status: string; resultCount: number; estimatedCredits: number; actualCredits: number; parserSource: string; createdAt: string; error: string | null }[] }>('/searches'),
  });

  const planMutation = useMutation({
    mutationFn: (text: string) => api<PlanResponse>('/searches/plan', { method: 'POST', body: { prompt: text } }),
    onSuccess: (data) => {
      setPlan(data);
      setSpec(data.spec);
      void queryClient.invalidateQueries({ queryKey: ['searches'] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not plan that search', description: error.message }),
  });

  const runMutation = useMutation({
    mutationFn: async () => {
      if (!plan || !spec) throw new Error('Plan a search first');
      await api(`/searches/${plan.searchId}`, { method: 'PATCH', body: spec });
      return api<{ id: string; note: string | null }>(`/searches/${plan.searchId}/run`, { method: 'POST' });
    },
    onSuccess: (data) => {
      if (data.note) toast.push({ tone: 'info', title: 'Search queued with a balance limit', description: data.note });
      void queryClient.invalidateQueries({ queryKey: ['searches'] });
      navigate(`/find-leads/${plan!.searchId}`);
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Search could not start', description: error.message }),
  });

  const importMutation = useMutation({
    mutationFn: (file: File) =>
      new Promise<{ imported: number; skipped: number; totalRows: number }>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Could not read that file'));
        reader.onload = () => {
          const base64 = String(reader.result ?? '').split(',')[1] ?? '';
          api<{ imported: number; skipped: number; totalRows: number }>('/import', { method: 'POST', body: { filename: file.name, base64 } })
            .then(resolve)
            .catch((error: Error) => reject(error));
        };
        reader.readAsDataURL(file);
      }),
    onSuccess: (result) => {
      setImportResult(result);
      toast.push({ tone: 'success', title: `Imported ${result.imported} of ${result.totalRows} rows`, description: `${result.skipped} rows were skipped.` });
      void queryClient.invalidateQueries({ queryKey: ['searches'] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Import failed', description: error.message }),
  });

  const signalCount = useMemo(() => spec?.buyingSignals.length ?? 0, [spec]);

  return (
    <div>
      <PageHeader
        title="Find leads"
        description="Describe who you want in one sentence. You see the parsed plan and its credit cost before anything runs — searching is free, you pay per saved lead."
        actions={
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-ink-200 bg-white px-3 py-2 text-[13px] font-medium text-ink-700 hover:bg-ink-50">
            {importMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4" />}
            Import CSV / XLSX
            <input
              type="file"
              accept=".csv,.xlsx,.xls"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) importMutation.mutate(file);
                event.target.value = '';
              }}
            />
          </label>
        }
      />

      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader title="Discovery brief" subtitle="Company type, place and the conditions that make them a fit" />
          <div className="space-y-3 px-5 py-4">
            <Textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="e.g. dental clinics in Pune with no website and at least 20 reviews"
              className="min-h-[110px]"
            />
            <div className="flex flex-wrap gap-1.5">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  onClick={() => setPrompt(example)}
                  className="rounded-full border border-ink-200 px-2.5 py-1 text-[11.5px] text-ink-600 hover:border-accent-300 hover:bg-accent-50 hover:text-accent-800"
                >
                  {example}
                </button>
              ))}
            </div>
            <div className="flex items-center justify-between gap-3">
              <p className="text-[11.5px] text-ink-400">Planning costs nothing and creates a draft you can edit.</p>
              <Button loading={planMutation.isPending} disabled={prompt.trim().length < 3} onClick={() => planMutation.mutate(prompt.trim())}>
                <Sparkles className="h-4 w-4" /> Plan search
              </Button>
            </div>
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader title="How credits work" subtitle="Charged only when work completes" />
          <div className="space-y-2.5 px-5 py-4 text-[12.5px] text-ink-600">
            <p className="flex justify-between"><span>Discovery, per saved lead</span><span className="font-medium text-ink-900">5</span></p>
            <p className="flex justify-between"><span>Website analysis</span><span className="font-medium text-ink-900">3</span></p>
            <p className="flex justify-between"><span>Standard enrichment</span><span className="font-medium text-ink-900">8</span></p>
            <p className="flex justify-between"><span>Advanced enrichment</span><span className="font-medium text-ink-900">20</span></p>
            <p className="flex justify-between"><span>AI operation</span><span className="font-medium text-ink-900">1</span></p>
            <p className="border-t border-ink-100 pt-2.5 text-[12px] text-ink-500">
              Discovery stops at the affordable count. No credit is charged for candidates that were filtered out.
            </p>
          </div>
        </Card>
      </div>

      {importResult ? (
        <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-[12.5px] text-emerald-900">
          Imported {importResult.imported} of {importResult.totalRows} rows · {importResult.skipped} skipped. Imported businesses appear under Leads and the map.
        </div>
      ) : null}

      {plan && spec ? (
        <Card className="mt-4">
          <CardHeader
            title="Review the plan"
            subtitle={`Parsed by ${plan.parserSource === 'ai' ? 'Gemini' : 'the deterministic parser'} · confidence ${Math.round(spec.confidence * 100)}%`}
            action={<Badge tone={plan.estimatedCredits > plan.balance ? 'warning' : 'accent'}>~{plan.estimatedCredits} credits</Badge>}
          />
          <div className="grid gap-4 px-5 py-4 lg:grid-cols-2">
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label>Industry / category</Label>
                  <Input value={spec.industry} onChange={(event) => setSpec({ ...spec, industry: event.target.value })} />
                </div>
                <div>
                  <Label>City</Label>
                  <Input value={spec.location.city ?? ''} onChange={(event) => setSpec({ ...spec, location: { ...spec.location, city: event.target.value || null } })} />
                </div>
                <div>
                  <Label>Website status</Label>
                  <Select value={spec.websiteStatus} onChange={(event) => setSpec({ ...spec, websiteStatus: event.target.value as Spec['websiteStatus'] })}>
                    <option value="any">Any</option>
                    <option value="missing">No website</option>
                    <option value="present">Has website</option>
                    <option value="broken">Broken website</option>
                    <option value="outdated">Outdated website</option>
                  </Select>
                </div>
                <div>
                  <Label hint="1–500">Leads to fetch</Label>
                  <Input type="number" min={1} max={500} value={spec.limit} onChange={(event) => setSpec({ ...spec, limit: Math.max(1, Math.min(500, Number(event.target.value) || 1)) })} />
                </div>
                <div>
                  <Label>Minimum reviews</Label>
                  <Input type="number" min={0} value={spec.minReviews} onChange={(event) => setSpec({ ...spec, minReviews: Math.max(0, Number(event.target.value) || 0) })} />
                </div>
                <div>
                  <Label>Minimum rating</Label>
                  <Input type="number" min={0} max={5} step={0.1} value={spec.minRating ?? ''} onChange={(event) => setSpec({ ...spec, minRating: event.target.value ? Number(event.target.value) : null })} />
                </div>
              </div>

              <div>
                <Label hint={`${signalCount} selected`}>Buying signals to look for</Label>
                <div className="flex flex-wrap gap-1.5">
                  {SIGNALS.map((signal) => {
                    const active = spec.buyingSignals.includes(signal);
                    return (
                      <button
                        key={signal}
                        onClick={() =>
                          setSpec({
                            ...spec,
                            buyingSignals: active ? spec.buyingSignals.filter((s) => s !== signal) : [...spec.buyingSignals, signal].slice(0, 8),
                          })
                        }
                        className={`rounded-md border px-2 py-1 text-[11.5px] ${active ? 'border-accent-600 bg-accent-50 text-accent-800' : 'border-ink-200 text-ink-600 hover:bg-ink-50'}`}
                      >
                        {signal.replace(/_/g, ' ').toLowerCase()}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-ink-100 pt-3">
                <p className="text-[12px] text-ink-500">Balance {plan.balance} credits · estimated {spec.limit * 5}</p>
                <Button loading={runMutation.isPending} onClick={() => runMutation.mutate()}>
                  <Search className="h-4 w-4" /> Run discovery
                </Button>
              </div>
            </div>

            <div className="rounded-lg border border-ink-200 bg-ink-50/50 p-3">
              <p className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-ink-800"><SlidersHorizontal className="h-3.5 w-3.5" /> Provider queries</p>
              <div className="space-y-1.5">
                {plan.plan.queries.map((query) => (
                  <div key={`${query.term}-${query.location}`} className="flex items-center justify-between rounded-md border border-ink-200 bg-white px-2.5 py-1.5 text-[12px]">
                    <span className="truncate text-ink-800">{query.term} in {query.location}</span>
                    <span className="shrink-0 text-ink-400">{query.radiusKm} km · {query.limit}</span>
                  </div>
                ))}
              </div>
              <p className="mb-1.5 mt-3 text-[12px] font-medium text-ink-800">What happens when you run it</p>
              <ol className="list-decimal space-y-1 pl-4 text-[11.5px] leading-snug text-ink-500">
                {plan.plan.strategy.map((step) => <li key={step}>{step}</li>)}
              </ol>
              {plan.warnings.length > 0 ? (
                <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11.5px] text-amber-900">
                  {plan.warnings.map((warning) => <p key={warning}>· {warning}</p>)}
                </div>
              ) : null}
            </div>
          </div>
        </Card>
      ) : null}

      <Card className="mt-4">
        <CardHeader title="Recent searches" subtitle="Saved drafts and completed runs" action={<Link to="/map" className="text-[12px] font-medium text-accent-700 hover:underline">Open map</Link>} />
        {searches.isLoading ? (
          <p className="px-5 py-6 text-[13px] text-ink-500">Loading searches…</p>
        ) : searches.error ? (
          <div className="p-4"><ErrorState message={(searches.error as Error).message} onRetry={() => searches.refetch()} /></div>
        ) : searches.data?.searches.length === 0 ? (
          <p className="px-5 py-8 text-center text-[13px] text-ink-400">No searches yet. Plan your first one above.</p>
        ) : (
          <div className="divide-y divide-ink-100">
            {searches.data?.searches.map((search) => (
              <Link key={search.id} to={`/find-leads/${search.id}`} className="flex items-start gap-3 px-5 py-3 hover:bg-ink-50">
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-[13px] text-ink-800">{search.prompt}</p>
                  <p className="mt-0.5 text-[11.5px] text-ink-400">
                    {search.status === 'COMPLETED'
                      ? `${search.resultCount} results · ${search.actualCredits} credits used`
                      : `~${search.estimatedCredits} credits estimated`}
                    {' · '}
                    {relativeTime(search.createdAt)}
                  </p>
                </div>
                <Badge tone={search.status === 'COMPLETED' ? 'success' : search.status === 'FAILED' ? 'danger' : search.status === 'RUNNING' ? 'info' : 'neutral'}>
                  {search.status.toLowerCase().replace(/_/g, ' ')}
                </Badge>
                <ArrowRight className="mt-1 h-3.5 w-3.5 shrink-0 text-ink-300" />
              </Link>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
