import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, ChevronLeft, ChevronRight, Download, Search, Tag, Trash2, Users } from 'lucide-react';
import { api, downloadExport } from '@/lib/api';
import { cn, formatNumber, relativeTime, scoreTone, signalLabel } from '@/lib/utils';
import { Badge, Button, buttonClass, Card, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton, useToast } from '@/components/ui';

type LeadRow = {
  id: string;
  businessId: string;
  name: string;
  industry: string | null;
  city: string | null;
  website: string | null;
  websiteStatus: string;
  phone: string | null;
  email: string | null;
  score: number | null;
  stage: string;
  stageKey: string;
  tags: string[];
  valueInPaise: number;
  lastActivityAt: string;
  signals: string[];
  contacts: { id: string; name: string | null; email: string | null }[];
};

type PipelineStage = { id: string; key: string; name: string };

const STAGES = [
  { key: '', label: 'All stages' },
  { key: 'new', label: 'New' },
  { key: 'qualified', label: 'Qualified' },
  { key: 'contacted', label: 'Contacted' },
  { key: 'interested', label: 'Interested' },
  { key: 'meeting', label: 'Meeting' },
  { key: 'proposal', label: 'Proposal' },
  { key: 'won', label: 'Won' },
  { key: 'lost', label: 'Lost' },
];

const PAGE_SIZE = 25;

export default function LeadsPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [stage, setStage] = useState('');
  const [q, setQ] = useState('');
  const [minScore, setMinScore] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkStage, setBulkStage] = useState('');
  const [bulkTag, setBulkTag] = useState('');

  const leads = useQuery({
    queryKey: ['leads', stage, q, minScore, page],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (stage) params.set('stage', stage);
      if (q) params.set('q', q);
      if (minScore) params.set('minScore', minScore);
      return api<{ total: number; page: number; pageSize: number; leads: LeadRow[] }>(`/leads?${params.toString()}`);
    },
  });

  const pipeline = useQuery({
    queryKey: ['pipeline'],
    queryFn: () => api<{ stages: PipelineStage[] }>('/pipeline'),
  });

  const bulk = useMutation({
    mutationFn: (input: { action: string; stageKey?: string; tags?: string[] }) =>
      api<{ updated?: number; deleted?: number; skipped: number }>('/leads/bulk', {
        method: 'POST',
        body: { ids: selected, ...input },
      }),
    onSuccess: (result, input) => {
      const count = result.updated ?? result.deleted ?? 0;
      const skipped = result.skipped > 0 ? ` ${result.skipped} were not in this workspace.` : '';
      toast.push({
        tone: 'success',
        title:
          input.action === 'delete'
            ? `${count} lead${count === 1 ? '' : 's'} deleted`
            : input.action === 'stage'
              ? `${count} lead${count === 1 ? '' : 's'} moved`
              : `${count} lead${count === 1 ? '' : 's'} updated`,
        description: skipped || undefined,
      });
      setSelected([]);
      setBulkTag('');
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
      void queryClient.invalidateQueries({ queryKey: ['pipeline'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Bulk update failed', description: error.message }),
  });

  const rows = leads.data?.leads ?? [];
  const total = leads.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const allOnPage = rows.length > 0 && rows.every((row) => selected.includes(row.id));

  const resetPage = () => {
    setPage(1);
    setSelected([]);
  };

  return (
    <div>
      <PageHeader
        title="Leads"
        description="Businesses you saved from discovery or imports. Scores are explainable and recomputed when new evidence arrives."
        actions={
          <>
            <Button
              variant="secondary"
              disabled={selected.length === 0}
              onClick={() =>
                downloadExport(`/export?format=csv&ids=${selected.join(',')}`, 'mantis-grid-leads.csv').catch((error: Error) =>
                  toast.push({ tone: 'error', title: 'Export failed', description: error.message }),
                )
              }
            >
              <Download className="h-4 w-4" /> Export {selected.length > 0 ? `(${selected.length})` : ''}
            </Button>
            <Link to="/find-leads" className={buttonClass('primary')}>
              <Search className="h-4 w-4" /> Find more leads
            </Link>
          </>
        }
      />

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-4 py-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-400" />
            <Input
              value={q}
              onChange={(event) => {
                setQ(event.target.value);
                resetPage();
              }}
              placeholder="Name, city or phone"
              className="h-8 w-[220px] py-0 pl-8 text-[12.5px]"
            />
          </div>
          <Select
            value={stage}
            onChange={(event) => {
              setStage(event.target.value);
              resetPage();
            }}
            className="h-8 w-[150px] py-0 text-[12px]"
          >
            {STAGES.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
          </Select>
          <Select
            value={minScore}
            onChange={(event) => {
              setMinScore(event.target.value);
              resetPage();
            }}
            className="h-8 w-[130px] py-0 text-[12px]"
          >
            <option value="">Any score</option>
            <option value="75">75+</option>
            <option value="55">55+</option>
            <option value="35">35+</option>
          </Select>
          <span className="ml-auto text-[12px] text-ink-500">{formatNumber(total)} leads</span>
        </div>

        {selected.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 bg-accent-50/50 px-4 py-2">
            <span className="text-[12px] font-medium text-ink-700">{selected.length} selected</span>
            <Select value={bulkStage} onChange={(event) => setBulkStage(event.target.value)} className="h-8 w-[170px] py-0 text-[12px]">
              <option value="">Move to stage…</option>
              {(pipeline.data?.stages ?? []).map((item) => (
                <option key={item.key} value={item.key}>{item.name}</option>
              ))}
            </Select>
            <Button
              size="sm"
              variant="secondary"
              loading={bulk.isPending}
              disabled={!bulkStage}
              onClick={() => bulk.mutate({ action: 'stage', stageKey: bulkStage })}
            >
              Apply
            </Button>
            <div className="flex items-center gap-1.5">
              <Input value={bulkTag} onChange={(event) => setBulkTag(event.target.value)} placeholder="tag" className="h-8 w-[120px] py-0 text-[12px]" />
              <Button
                size="sm"
                variant="secondary"
                loading={bulk.isPending}
                disabled={!bulkTag.trim()}
                onClick={() => bulk.mutate({ action: 'tag', tags: [bulkTag.trim()] })}
              >
                <Tag className="h-3.5 w-3.5" /> Add tag
              </Button>
            </div>
            <Button
              size="sm"
              variant="danger"
              loading={bulk.isPending}
              className="ml-auto"
              onClick={() => {
                if (window.confirm(`Delete ${selected.length} lead${selected.length === 1 ? '' : 's'}? Their activity history is removed too. The discovered businesses stay in discovery.`)) {
                  bulk.mutate({ action: 'delete' });
                }
              }}
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected([])}>Clear</Button>
          </div>
        ) : null}

        {leads.isLoading ? (
          <div className="space-y-2 p-4">{Array.from({ length: 6 }).map((_, index) => <Skeleton key={index} className="h-12" />)}</div>
        ) : leads.error ? (
          <div className="p-4"><ErrorState message={(leads.error as Error).message} onRetry={() => leads.refetch()} /></div>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<Building2 className="h-4 w-4" />}
            title={stage || minScore || q ? 'No leads match these filters' : 'No leads yet'}
            description={
              stage || minScore || q
                ? 'Clear the filters to see the whole workspace.'
                : 'Run a discovery search and save the businesses worth working, or import a list you already own.'
            }
            action={stage || minScore || q ? undefined : <Link to="/find-leads"><Button size="sm">Find leads</Button></Link>}
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="table-base">
                <thead>
                  <tr>
                    <th className="w-8">
                      <input
                        type="checkbox"
                        aria-label="Select every lead on this page"
                        checked={allOnPage}
                        onChange={(event) => setSelected(event.target.checked ? [...new Set([...selected, ...rows.map((row) => row.id)])] : selected.filter((id) => !rows.some((row) => row.id === id)))}
                      />
                    </th>
                    <th>Business</th>
                    <th className="w-16">Score</th>
                    <th>Stage</th>
                    <th>Signals</th>
                    <th>Contacts</th>
                    <th className="w-28">Last activity</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((lead) => {
                    const tone = scoreTone(lead.score);
                    return (
                      <tr key={lead.id}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Select ${lead.name}`}
                            checked={selected.includes(lead.id)}
                            onChange={(event) => setSelected((prev) => (event.target.checked ? [...prev, lead.id] : prev.filter((id) => id !== lead.id)))}
                          />
                        </td>
                        <td>
                          <Link to={`/leads/${lead.id}`} className="block">
                            <span className="block text-[13px] font-medium text-ink-900 hover:text-accent-700">{lead.name}</span>
                            <span className="block text-[11.5px] text-ink-500">{[lead.industry, lead.city].filter(Boolean).join(' · ') || '—'}{lead.phone ? ` · ${lead.phone}` : ''}</span>
                          </Link>
                        </td>
                        <td>
                          <span className={cn('inline-flex h-7 min-w-7 items-center justify-center rounded-md border px-1.5 text-[11.5px] font-semibold', tone.className)}>{lead.score ?? '—'}</span>
                        </td>
                        <td><Badge tone="neutral">{lead.stage}</Badge></td>
                        <td>
                          <div className="flex flex-wrap gap-1">
                            {lead.signals.slice(0, 2).map((type) => <Badge key={type} tone="neutral" className="text-[10.5px]">{signalLabel(type)}</Badge>)}
                            {lead.signals.length > 2 ? <Badge tone="neutral" className="text-[10.5px]">+{lead.signals.length - 2}</Badge> : null}
                            {lead.signals.length === 0 ? <span className="text-[11.5px] text-ink-400">none</span> : null}
                          </div>
                        </td>
                        <td>
                          <span className="text-[11.5px] text-ink-600">
                            {lead.contacts.length > 0 ? lead.contacts.slice(0, 1).map((c) => c.name ?? c.email).join('') : '—'}
                            {lead.contacts.length > 1 ? ` +${lead.contacts.length - 1}` : ''}
                          </span>
                        </td>
                        <td className="text-[11.5px] text-ink-500">{relativeTime(lead.lastActivityAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {pageCount > 1 ? (
              <div className="flex items-center justify-between gap-2 border-t border-ink-100 px-4 py-2.5">
                <span className="text-[11.5px] text-ink-500">
                  Page {page} of {pageCount} · showing {(page - 1) * PAGE_SIZE + 1}–{(page - 1) * PAGE_SIZE + rows.length} of {formatNumber(total)}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => { setPage((current) => Math.max(1, current - 1)); setSelected([]); }}>
                    <ChevronLeft className="h-3.5 w-3.5" /> Previous
                  </Button>
                  <Button size="sm" variant="secondary" disabled={page >= pageCount} onClick={() => { setPage((current) => Math.min(pageCount, current + 1)); setSelected([]); }}>
                    Next <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </Card>

      <p className="mt-2 flex items-center gap-1.5 text-[11.5px] text-ink-400">
        <Users className="h-3.5 w-3.5" /> Bulk stage, tag and delete changes are written to every selected lead's activity history.
      </p>
    </div>
  );
}
