import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatCurrency, formatDate, formatNumber, relativeTime } from '@/lib/utils';
import { Badge, Button, Card, CardHeader, ErrorState, Input, Label, Modal, PageHeader, Skeleton, Stat, Tabs, useToast } from '@/components/ui';

type Overview = {
  metrics: { users: number; activeUsers: number; organizations: number; searches: number; businesses: number; creditsConsumed: number; failedJobs: number; revenueInPaise: number };
  subscriptions: { plan: string; count: number }[];
  jobs: { id: string; type: string; status: string; progress: number; stage: string; attempts: number; lastError: string | null; createdAt: string }[];
  recentAudit: { id: string; action: string; entity: string; entityId: string; at: string; user: string; org: string | null }[];
  recentSignups: { id: string; email: string; name: string; createdAt: string; isAdmin: boolean; suspendedAt: string | null }[];
  providers: { provider: string; configured: boolean; status: string; detail: string }[];
};

type AdminUser = {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  emailVerifiedAt: string | null;
  suspendedAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  organizations: { id: string; name: string; role: string }[];
};

type AdminOrg = {
  id: string;
  name: string;
  slug: string;
  planSlug: string;
  balance: number;
  suspendedAt: string | null;
  createdAt: string;
  members: number;
  searches: number;
  savedLeads: number;
  subscription: { status: string; plan: string } | null;
};

type Job = { id: string; type: string; status: string; progress: number; stage: string; attempts: number; lastError: string | null; orgId: string | null; createdAt: string; updatedAt: string };

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'users', label: 'Users' },
  { key: 'organizations', label: 'Organizations' },
  { key: 'providers', label: 'Providers' },
  { key: 'jobs', label: 'Jobs' },
  { key: 'audit-logs', label: 'Audit log' },
  { key: 'plans', label: 'Plans & flags' },
] as const;

type TabKey = (typeof TABS)[number]['key'];

export default function AdminPage() {
  const { tab } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const active = (TABS.find((item) => item.key === tab)?.key ?? 'overview') as TabKey;
  const [q, setQ] = useState('');
  const [creditOrg, setCreditOrg] = useState<AdminOrg | null>(null);
  const [creditAmount, setCreditAmount] = useState('100');
  const [creditNote, setCreditNote] = useState('Support adjustment');

  const overview = useQuery({ queryKey: ['admin-overview'], queryFn: () => api<Overview>('/admin/overview') });
  const users = useQuery({ queryKey: ['admin-users', q], queryFn: () => api<{ total: number; users: AdminUser[] }>(`/admin/users?pageSize=50${q ? `&q=${encodeURIComponent(q)}` : ''}`), enabled: active === 'users' });
  const orgs = useQuery({ queryKey: ['admin-orgs'], queryFn: () => api<{ total: number; organizations: AdminOrg[] }>('/admin/organizations?pageSize=50'), enabled: active === 'organizations' });
  const providers = useQuery({ queryKey: ['admin-providers'], queryFn: () => api<{ providers: Overview['providers']; discovery: { id: string; label: string; configured: boolean; health: { ok: boolean; detail: string } }[] }>('/admin/providers'), enabled: active === 'providers' });
  const jobs = useQuery({ queryKey: ['admin-jobs'], queryFn: () => api<{ jobs: Job[] }>('/admin/jobs'), enabled: active === 'jobs' });
  const audit = useQuery({ queryKey: ['admin-audit'], queryFn: () => api<{ total: number; logs: { id: string; action: string; entity: string; entityId: string; at: string; user: string; org: string | null; ip: string | null; meta: Record<string, unknown> }[] }>('/admin/audit-logs?pageSize=50'), enabled: active === 'audit-logs' });
  const plans = useQuery({ queryKey: ['admin-plans'], queryFn: () => api<{ plans: { slug: string; name: string; priceInPaise: number; credits: number; isActive: boolean; features: string[] }[] }>('/admin/plans'), enabled: active === 'plans' });
  const flags = useQuery({ queryKey: ['admin-flags'], queryFn: () => api<{ flags: { key: string; enabled: boolean; description: string | null }[] }>('/admin/flags'), enabled: active === 'plans' });

  const updateUser = useMutation({
    mutationFn: (input: { id: string; body: Record<string, unknown> }) => api(`/admin/users/${input.id}`, { method: 'PATCH', body: input.body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      toast.push({ tone: 'success', title: 'User updated' });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Update failed', description: error.message }),
  });

  const updateOrg = useMutation({
    mutationFn: (input: { id: string; suspended: boolean }) => api(`/admin/organizations/${input.id}`, { method: 'PATCH', body: { suspended: input.suspended } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] });
      toast.push({ tone: 'success', title: 'Organization updated' });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Update failed', description: error.message }),
  });

  const adjustCredits = useMutation({
    mutationFn: () => api<{ balance: number }>('/admin/credits', { method: 'POST', body: { orgId: creditOrg?.id, amount: Number(creditAmount), note: creditNote } }),
    onSuccess: (result) => {
      toast.push({ tone: 'success', title: `Credits adjusted · balance ${result.balance}` });
      setCreditOrg(null);
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Adjustment failed', description: error.message }),
  });

  const retryJob = useMutation({
    mutationFn: (id: string) => api(`/admin/jobs/${id}/retry`, { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-jobs'] });
      toast.push({ tone: 'success', title: 'Job re-queued' });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not retry', description: error.message }),
  });

  const updatePlan = useMutation({
    mutationFn: (input: { slug: string; body: Record<string, unknown> }) => api(`/admin/plans/${input.slug}`, { method: 'PATCH', body: input.body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-plans'] });
      void queryClient.invalidateQueries({ queryKey: ['plans'] });
      toast.push({ tone: 'success', title: 'Plan updated' });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not update the plan', description: error.message }),
  });

  const toggleFlag = useMutation({
    mutationFn: (input: { key: string; enabled: boolean }) => api(`/admin/flags/${input.key}`, { method: 'PATCH', body: { enabled: input.enabled } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['admin-flags'] }),
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not toggle the flag', description: error.message }),
  });

  return (
    <div>
      <PageHeader
        title="Administration"
        description="Platform-level view across every workspace. Actions here are written to the audit log with your user id."
        actions={<Badge tone="accent" dot>platform admin</Badge>}
      />

      <Tabs tabs={TABS.map((item) => ({ key: item.key, label: item.label }))} value={active} onChange={(key) => navigate(`/admin/${key}`)} className="mb-4" />

      {active === 'overview' ? (
        overview.isLoading ? <Skeleton className="h-64" /> : overview.error ? <ErrorState message={(overview.error as Error).message} onRetry={() => overview.refetch()} /> : overview.data ? (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Stat label="Users" value={formatNumber(overview.data.metrics.users)} note={`${overview.data.metrics.activeUsers} active in 7 days`} />
              <Stat label="Organizations" value={formatNumber(overview.data.metrics.organizations)} note={`${formatNumber(overview.data.metrics.businesses)} businesses discovered`} />
              <Stat label="Credits consumed" value={formatNumber(overview.data.metrics.creditsConsumed)} note={`${formatNumber(overview.data.metrics.searches)} searches run`} />
              <Stat label="Revenue" value={formatCurrency(overview.data.metrics.revenueInPaise)} note={`${overview.data.metrics.failedJobs} failed jobs`} />
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader title="Recent signups" />
                <div className="divide-y divide-ink-100">
                  {overview.data.recentSignups.map((user) => (
                    <div key={user.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
                      <div className="min-w-0">
                        <p className="truncate text-[12.5px] font-medium text-ink-900">{user.name} {user.isAdmin ? <Badge tone="accent">admin</Badge> : null}</p>
                        <p className="truncate text-[11px] text-ink-500">{user.email} · {relativeTime(user.createdAt)}</p>
                      </div>
                      {user.suspendedAt ? <Badge tone="danger">suspended</Badge> : null}
                    </div>
                  ))}
                </div>
              </Card>
              <Card>
                <CardHeader title="Recent jobs" subtitle="Worker activity across workspaces" />
                <div className="divide-y divide-ink-100">
                  {overview.data.jobs.map((job) => (
                    <div key={job.id} className="flex items-center justify-between gap-3 px-5 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-[12px] text-ink-800">{job.type.replace(/_/g, ' ').toLowerCase()}</p>
                        <p className="text-[11px] text-ink-400">{job.stage} · {job.progress}% · {relativeTime(job.createdAt)}</p>
                      </div>
                      <Badge tone={job.status === 'FAILED' ? 'danger' : job.status === 'COMPLETED' ? 'success' : 'info'}>{job.status.toLowerCase()}</Badge>
                    </div>
                  ))}
                </div>
              </Card>
            </div>

            <Card>
              <CardHeader title="Recent audit entries" />
              <div className="divide-y divide-ink-100">
                {overview.data.recentAudit.map((entry) => (
                  <div key={entry.id} className="flex flex-wrap items-center gap-2 px-5 py-2 text-[12px]">
                    <Badge tone="neutral">{entry.action.toLowerCase().replace(/_/g, ' ')}</Badge>
                    <span className="text-ink-600">{entry.entity}</span>
                    <span className="text-ink-400">{entry.user}{entry.org ? ` · ${entry.org}` : ''}</span>
                    <span className="ml-auto text-[11px] text-ink-400">{relativeTime(entry.at)}</span>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        ) : null
      ) : active === 'users' ? (
        <Card>
          <CardHeader title="Users" subtitle="Suspend accounts or grant platform admin" action={<div className="relative"><Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-400" /><Input value={q} onChange={(event) => setQ(event.target.value)} placeholder="Email or name" className="h-8 w-[220px] py-0 pl-8 text-[12.5px]" /></div>} />
          {users.isLoading ? <div className="p-4"><Skeleton className="h-40" /></div> : users.error ? <div className="p-4"><ErrorState message={(users.error as Error).message} onRetry={() => users.refetch()} /></div> : (
            <div className="overflow-x-auto">
              <table className="table-base">
                <thead><tr><th>User</th><th>Workspaces</th><th>Last login</th><th className="w-24">Status</th><th className="w-40" /></tr></thead>
                <tbody>
                  {users.data?.users.map((user) => (
                    <tr key={user.id}>
                      <td>
                        <span className="block text-[12.5px] font-medium text-ink-900">{user.name} {user.isAdmin ? <Badge tone="accent">admin</Badge> : null}</span>
                        <span className="block text-[11px] text-ink-500">{user.email} · joined {formatDate(user.createdAt)}</span>
                      </td>
                      <td className="text-[11.5px] text-ink-600">{user.organizations.map((org) => `${org.name} (${org.role.toLowerCase()})`).join(', ') || '—'}</td>
                      <td className="text-[11.5px] text-ink-500">{user.lastLoginAt ? relativeTime(user.lastLoginAt) : 'never'}</td>
                      <td>
                        {user.suspendedAt ? <Badge tone="danger">suspended</Badge> : user.emailVerifiedAt ? <Badge tone="success">active</Badge> : <Badge tone="warning">unverified</Badge>}
                      </td>
                      <td className="text-right">
                        <div className="flex justify-end gap-2">
                          <button className="text-[11.5px] font-medium text-ink-600 hover:underline" onClick={() => updateUser.mutate({ id: user.id, body: { isAdmin: !user.isAdmin } })}>
                            {user.isAdmin ? 'Demote' : 'Make admin'}
                          </button>
                          <button className="text-[11.5px] font-medium text-rose-600 hover:underline" onClick={() => updateUser.mutate({ id: user.id, body: { suspended: !user.suspendedAt } })}>
                            {user.suspendedAt ? 'Restore' : 'Suspend'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : active === 'organizations' ? (
        <Card>
          <CardHeader title="Organizations" subtitle="Balances, usage and suspension" />
          {orgs.isLoading ? <div className="p-4"><Skeleton className="h-40" /></div> : orgs.error ? <div className="p-4"><ErrorState message={(orgs.error as Error).message} onRetry={() => orgs.refetch()} /></div> : (
            <div className="overflow-x-auto">
              <table className="table-base">
                <thead><tr><th>Workspace</th><th>Plan</th><th className="w-24">Balance</th><th className="w-24">Members</th><th className="w-24">Leads</th><th className="w-24">Searches</th><th className="w-32" /></tr></thead>
                <tbody>
                  {orgs.data?.organizations.map((org) => (
                    <tr key={org.id}>
                      <td>
                        <span className="block text-[12.5px] font-medium text-ink-900">{org.name} {org.suspendedAt ? <Badge tone="danger">suspended</Badge> : null}</span>
                        <span className="block text-[11px] text-ink-500">{org.slug} · created {formatDate(org.createdAt)}</span>
                      </td>
                      <td className="text-[12px] capitalize text-ink-700">{org.planSlug}{org.subscription ? ` · ${org.subscription.status.toLowerCase()}` : ''}</td>
                      <td className="text-[12.5px] tabular-nums text-ink-800">{formatNumber(org.balance)}</td>
                      <td className="text-[12px] text-ink-600">{org.members}</td>
                      <td className="text-[12px] text-ink-600">{org.savedLeads}</td>
                      <td className="text-[12px] text-ink-600">{org.searches}</td>
                      <td className="text-right">
                        <div className="flex justify-end gap-2">
                          <button className="text-[11.5px] font-medium text-accent-700 hover:underline" onClick={() => setCreditOrg(org)}>Credits</button>
                          <button className="text-[11.5px] font-medium text-rose-600 hover:underline" onClick={() => updateOrg.mutate({ id: org.id, suspended: !org.suspendedAt })}>
                            {org.suspendedAt ? 'Unsuspend' : 'Suspend'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : active === 'providers' ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="Platform providers" subtitle="Read from the API environment" />
            {providers.isLoading ? <Skeleton className="m-4 h-40" /> : (
              <div className="divide-y divide-ink-100">
                {providers.data?.providers.map((provider) => (
                  <div key={provider.provider} className="flex items-start gap-2 px-5 py-3">
                    <span className={cn('mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full', provider.status === 'LIVE' ? 'bg-emerald-500' : provider.status === 'DEGRADED' ? 'bg-amber-500' : 'bg-ink-300')} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[12.5px] font-medium text-ink-900">{provider.provider}</p>
                        <span className="text-[10.5px] uppercase tracking-wide text-ink-400">{provider.status.replace(/_/g, ' ')}</span>
                      </div>
                      <p className="mt-0.5 text-[11.5px] leading-snug text-ink-500">{provider.detail}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
          <Card>
            <CardHeader title="Discovery providers" subtitle="Live health check" />
            {providers.isLoading ? <Skeleton className="m-4 h-40" /> : (
              <div className="divide-y divide-ink-100">
                {providers.data?.discovery.map((provider) => (
                  <div key={provider.id} className="flex items-start justify-between gap-3 px-5 py-3">
                    <div>
                      <p className="text-[12.5px] font-medium text-ink-900">{provider.label}</p>
                      <p className="text-[11.5px] text-ink-500">{provider.health.detail}</p>
                    </div>
                    <Badge tone={provider.health.ok ? 'success' : provider.configured ? 'danger' : 'neutral'}>
                      {provider.configured ? (provider.health.ok ? 'healthy' : 'failing') : 'off'}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      ) : active === 'jobs' ? (
        <Card>
          <CardHeader title="Job queue" subtitle="Durable leases, retries and failures" action={<Button size="sm" variant="secondary" onClick={() => void jobs.refetch()}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>} />
          {jobs.isLoading ? <div className="p-4"><Skeleton className="h-40" /></div> : jobs.error ? <div className="p-4"><ErrorState message={(jobs.error as Error).message} onRetry={() => jobs.refetch()} /></div> : (
            <div className="overflow-x-auto">
              <table className="table-base">
                <thead><tr><th>Job</th><th>Status</th><th className="w-28">Progress</th><th className="w-16">Tries</th><th>Error</th><th className="w-24" /></tr></thead>
                <tbody>
                  {jobs.data?.jobs.map((job) => (
                    <tr key={job.id}>
                      <td>
                        <span className="block text-[12px] font-medium text-ink-900">{job.type.replace(/_/g, ' ').toLowerCase()}</span>
                        <span className="block text-[11px] text-ink-400">{job.stage} · {relativeTime(job.createdAt)}</span>
                      </td>
                      <td><Badge tone={job.status === 'FAILED' ? 'danger' : job.status === 'RUNNING' ? 'info' : job.status === 'COMPLETED' ? 'success' : 'neutral'}>{job.status.toLowerCase()}</Badge></td>
                      <td className="text-[12px] tabular-nums text-ink-600">{job.progress}%</td>
                      <td className="text-[12px] text-ink-600">{job.attempts}</td>
                      <td className="max-w-[240px] truncate text-[11px] text-rose-700">{job.lastError ?? '—'}</td>
                      <td className="text-right">
                        {!['RUNNING', 'QUEUED'].includes(job.status) ? (
                          <button className="text-[11.5px] font-medium text-accent-700 hover:underline" onClick={() => retryJob.mutate(job.id)}>Retry</button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : active === 'audit-logs' ? (
        <Card>
          <CardHeader title="Audit log" subtitle={`${audit.data?.total ?? 0} entries`} />
          {audit.isLoading ? <div className="p-4"><Skeleton className="h-40" /></div> : audit.error ? <div className="p-4"><ErrorState message={(audit.error as Error).message} onRetry={() => audit.refetch()} /></div> : (
            <div className="overflow-x-auto">
              <table className="table-base">
                <thead><tr><th>Action</th><th>Entity</th><th>User</th><th>Workspace</th><th>IP</th><th className="w-32">When</th></tr></thead>
                <tbody>
                  {audit.data?.logs.map((log) => (
                    <tr key={log.id}>
                      <td className="text-[12px] font-medium text-ink-800">{log.action.toLowerCase().replace(/_/g, ' ')}</td>
                      <td className="text-[11.5px] text-ink-500">{log.entity}{log.entityId ? ` · ${log.entityId.slice(0, 10)}` : ''}</td>
                      <td className="text-[11.5px] text-ink-600">{log.user}</td>
                      <td className="text-[11.5px] text-ink-500">{log.org ?? '—'}</td>
                      <td className="text-[11px] text-ink-400">{log.ip ?? '—'}</td>
                      <td className="text-[11.5px] text-ink-500">{formatDate(log.at, true)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="Plans" subtitle="Price and credit pack per plan" />
            {plans.isLoading ? <Skeleton className="m-4 h-40" /> : plans.error ? <div className="p-4"><ErrorState message={(plans.error as Error).message} onRetry={() => plans.refetch()} /></div> : (
              <div className="divide-y divide-ink-100">
                {plans.data?.plans.map((plan) => (
                  <div key={plan.slug} className="px-5 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-[12.5px] font-medium text-ink-900">{plan.name}</p>
                      <Badge tone={plan.isActive ? 'success' : 'neutral'}>{plan.isActive ? 'active' : 'inactive'}</Badge>
                      <span className="ml-auto text-[11.5px] text-ink-500">{formatCurrency(plan.priceInPaise)} · {formatNumber(plan.credits)} credits</span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-end gap-2">
                      <div className="w-[120px]"><Label>Price (₹)</Label><Input type="number" min={0} defaultValue={plan.priceInPaise / 100} onBlur={(event) => { const paise = Math.round(Number(event.target.value) * 100); if (paise !== plan.priceInPaise) updatePlan.mutate({ slug: plan.slug, body: { priceInPaise: paise } }); }} className="h-8 text-[12px]" /></div>
                      <div className="w-[120px]"><Label>Credits</Label><Input type="number" min={0} defaultValue={plan.credits} onBlur={(event) => { const credits = Number(event.target.value); if (credits !== plan.credits) updatePlan.mutate({ slug: plan.slug, body: { credits } }); }} className="h-8 text-[12px]" /></div>
                      <Button size="sm" variant="secondary" onClick={() => updatePlan.mutate({ slug: plan.slug, body: { isActive: !plan.isActive } })}>{plan.isActive ? 'Disable' : 'Enable'}</Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
          <Card>
            <CardHeader title="Feature flags" subtitle="Runtime switches read by the app" />
            {flags.isLoading ? <Skeleton className="m-4 h-40" /> : flags.error ? <div className="p-4"><ErrorState message={(flags.error as Error).message} onRetry={() => flags.refetch()} /></div> : (
              <div className="divide-y divide-ink-100">
                {flags.data?.flags.map((flag) => (
                  <div key={flag.key} className="flex items-center justify-between gap-3 px-5 py-3">
                    <div>
                      <p className="text-[12.5px] font-medium text-ink-900">{flag.key}</p>
                      <p className="text-[11px] text-ink-500">{flag.description ?? 'No description'}</p>
                    </div>
                    <button
                      onClick={() => toggleFlag.mutate({ key: flag.key, enabled: !flag.enabled })}
                      className={cn('relative h-5 w-9 rounded-full transition-colors', flag.enabled ? 'bg-accent-600' : 'bg-ink-200')}
                      aria-label={`Toggle ${flag.key}`}
                    >
                      <span className={cn('absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform', flag.enabled ? 'translate-x-4' : 'translate-x-0.5')} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      <Modal
        open={!!creditOrg}
        onClose={() => setCreditOrg(null)}
        title={`Adjust credits · ${creditOrg?.name ?? ''}`}
        description="Positive adds credits, negative corrects them. Both are written to the ledger."
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreditOrg(null)}>Cancel</Button>
            <Button loading={adjustCredits.isPending} onClick={() => adjustCredits.mutate()}>Apply</Button>
          </>
        }
      >
        <div className="space-y-3">
          <div><Label>Amount</Label><Input type="number" value={creditAmount} onChange={(event) => setCreditAmount(event.target.value)} /></div>
          <div><Label>Note</Label><Input value={creditNote} onChange={(event) => setCreditNote(event.target.value)} /></div>
          <p className="text-[11.5px] text-ink-500">Current balance is {formatNumber(creditOrg?.balance ?? 0)} credits.</p>
        </div>
      </Modal>

      <p className="mt-4 flex items-center gap-1.5 text-[11.5px] text-ink-400">
        <ShieldCheck className="h-3.5 w-3.5" /> Admin endpoints verify the platform admin flag on every request.
      </p>
    </div>
  );
}
