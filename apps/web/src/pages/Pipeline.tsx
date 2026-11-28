import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GripVertical, KanbanSquare, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatCurrency, relativeTime, scoreTone } from '@/lib/utils';
import { Badge, Button, buttonClass, Card, CardHeader, ErrorState, Input, Label, Modal, PageHeader, Skeleton, useToast } from '@/components/ui';

type PipelineLead = { id: string; businessId: string; name: string; city: string | null; score: number | null; valueInPaise: number; tags: string[]; lastActivityAt: string; website: string | null };
type Stage = { id: string; key: string; name: string; color: string; leads: PipelineLead[] };
type Pipeline = { id?: string; name?: string; stages: Stage[] };

export default function PipelinePage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [dragging, setDragging] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<string | null>(null);
  const [stageOpen, setStageOpen] = useState(false);
  const [stageName, setStageName] = useState('');

  const pipeline = useQuery({
    queryKey: ['pipeline'],
    queryFn: () => api<Pipeline>('/pipeline'),
  });

  const move = useMutation({
    mutationFn: (input: { leadId: string; stageKey: string }) => api(`/leads/${input.leadId}`, { method: 'PATCH', body: { stageKey: input.stageKey } }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: ['pipeline'] });
      const previous = queryClient.getQueryData<Pipeline>(['pipeline']);
      if (previous) {
        let moved: PipelineLead | undefined;
        const stripped = previous.stages.map((stage) => {
          const found = stage.leads.find((lead) => lead.id === input.leadId);
          if (found) moved = found;
          return { ...stage, leads: stage.leads.filter((lead) => lead.id !== input.leadId) };
        });
        queryClient.setQueryData<Pipeline>(['pipeline'], {
          ...previous,
          stages: stripped.map((stage) => (stage.key === input.stageKey && moved ? { ...stage, leads: [moved!, ...stage.leads] } : stage)),
        });
      }
      return { previous };
    },
    onError: (error: Error, _input, context) => {
      if (context?.previous) queryClient.setQueryData(['pipeline'], context.previous);
      toast.push({ tone: 'error', title: 'Could not move that lead', description: error.message });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['pipeline'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const createStage = useMutation({
    mutationFn: () => api('/pipeline/stages', { method: 'POST', body: { name: stageName.trim() } }),
    onSuccess: () => {
      setStageOpen(false);
      setStageName('');
      void queryClient.invalidateQueries({ queryKey: ['pipeline'] });
      toast.push({ tone: 'success', title: 'Stage added' });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not add the stage', description: error.message }),
  });

  if (pipeline.isLoading) return <div className="space-y-4"><Skeleton className="h-8 w-48" /><div className="grid gap-3 lg:grid-cols-4">{Array.from({ length: 4 }).map((_, index) => <Skeleton key={index} className="h-72" />)}</div></div>;
  if (pipeline.error) return <ErrorState message={(pipeline.error as Error).message} onRetry={() => pipeline.refetch()} />;

  const stages = pipeline.data?.stages ?? [];
  const total = stages.reduce((sum, stage) => sum + stage.leads.length, 0);
  const value = stages.reduce((sum, stage) => sum + stage.leads.reduce((inner, lead) => inner + lead.valueInPaise, 0), 0);

  return (
    <div>
      <PageHeader
        title="Pipeline"
        description={`${total} saved leads · ${formatCurrency(value)} tracked value. Drag a card to move it; the change is saved to the server.`}
        actions={
          <Button variant="secondary" onClick={() => setStageOpen(true)}>
            <Plus className="h-4 w-4" /> Add stage
          </Button>
        }
      />

      {stages.length === 0 ? (
        <Card>
          <CardHeader title="No pipeline" />
          <p className="px-5 py-8 text-[13px] text-ink-500">A default pipeline is created when your workspace is set up. Add a stage to start.</p>
        </Card>
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-3">
          {stages.map((stage) => (
            <div
              key={stage.id}
              onDragOver={(event) => {
                event.preventDefault();
                setOverStage(stage.key);
              }}
              onDragLeave={() => setOverStage((current) => (current === stage.key ? null : current))}
              onDrop={(event) => {
                event.preventDefault();
                setOverStage(null);
                const leadId = event.dataTransfer.getData('text/plain') || dragging;
                if (leadId) move.mutate({ leadId, stageKey: stage.key });
                setDragging(null);
              }}
              className={cn(
                'flex w-[292px] shrink-0 flex-col rounded-xl border bg-ink-100/60 transition-colors',
                overStage === stage.key ? 'border-accent-500 bg-accent-50/60' : 'border-ink-200',
              )}
            >
              <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className={cn('h-2 w-2 rounded-full', stage.color === 'green' ? 'bg-emerald-500' : stage.color === 'red' ? 'bg-rose-500' : stage.color === 'amber' ? 'bg-amber-500' : 'bg-ink-400')} />
                  <p className="truncate text-[12.5px] font-semibold text-ink-800">{stage.name}</p>
                </div>
                <Badge tone="neutral">{stage.leads.length}</Badge>
              </div>
              <div className="min-h-[120px] flex-1 space-y-2 px-2 pb-3">
                {stage.leads.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-ink-300 px-2 py-6 text-center text-[11.5px] text-ink-400">Drop leads here</p>
                ) : (
                  stage.leads.map((lead) => {
                    const tone = scoreTone(lead.score);
                    return (
                      <div
                        key={lead.id}
                        draggable
                        onDragStart={(event) => {
                          event.dataTransfer.setData('text/plain', lead.id);
                          event.dataTransfer.effectAllowed = 'move';
                          setDragging(lead.id);
                        }}
                        onDragEnd={() => setDragging(null)}
                        className={cn('cursor-grab rounded-lg border border-ink-200 bg-white px-3 py-2.5 shadow-card active:cursor-grabbing', dragging === lead.id ? 'opacity-60' : '')}
                      >
                        <div className="flex items-start gap-2">
                          <GripVertical className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-300" />
                          <div className="min-w-0 flex-1">
                            <Link to={`/leads/${lead.id}`} className="block truncate text-[12.5px] font-medium text-ink-900 hover:text-accent-700">{lead.name}</Link>
                            <p className="truncate text-[11px] text-ink-500">{lead.city ?? 'Unknown city'}{lead.valueInPaise > 0 ? ` · ${formatCurrency(lead.valueInPaise)}` : ''}</p>
                          </div>
                          <span className={cn('flex h-6 min-w-6 items-center justify-center rounded border px-1 text-[10.5px] font-semibold', tone.className)}>{lead.score ?? '—'}</span>
                        </div>
                        <p className="mt-1 pl-5 text-[10.5px] text-ink-400">{relativeTime(lead.lastActivityAt)}</p>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="mt-2 flex items-center gap-2 text-[11.5px] text-ink-400">
        <KanbanSquare className="h-3.5 w-3.5" /> Moving a card writes a stage-change activity to the lead.
        <Link to="/leads" className={cn(buttonClass('ghost', 'sm'), 'ml-auto')}>Open lead table</Link>
      </div>

      <Modal
        open={stageOpen}
        onClose={() => setStageOpen(false)}
        title="Add a pipeline stage"
        description="Admins and the owner can change the pipeline."
        footer={
          <>
            <Button variant="secondary" onClick={() => setStageOpen(false)}>Cancel</Button>
            <Button loading={createStage.isPending} disabled={stageName.trim().length < 2} onClick={() => createStage.mutate()}>Add stage</Button>
          </>
        }
      >
        <div><Label>Stage name</Label><Input value={stageName} onChange={(event) => setStageName(event.target.value)} placeholder="Nurture" /></div>
      </Modal>
    </div>
  );
}
