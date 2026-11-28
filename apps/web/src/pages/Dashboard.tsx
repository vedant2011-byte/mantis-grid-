import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  ArrowUpRight,
  Building2,
  CalendarClock,
  CheckCircle2,
  CircleDollarSign,
  Mail,
  MapPin,
  Search,
  Sparkles,
  Target,
  Users,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatNumber, relativeTime, scoreTone, signalLabel, cn } from '@/lib/utils';
import { useSession } from '@/lib/session';
import { Badge, Button, buttonClass, Card, CardHeader, EmptyState, ErrorState, PageHeader, Progress, Skeleton, Stat } from '@/components/ui';
import { BarsChart, DonutChart, Funnel, TrendChart } from '@/components/charts';

type Dashboard = {
  orgName: string;
  role: string;
  metrics: {
    discovered: number;
    saved: number;
    qualified: number;
    enrichedContacts: number;
    activeCampaigns: number;
    messagesSent: number;
    replyRate: number;
    meetings: number;
    won: number;
    conversionRate: number;
    creditsRemaining: number;
    creditsUsed: number;
  };
  series: { date: string; leads: number; searches: number }[];
  scoreDistribution: { category: string; count: number }[];
  industries: { label: string; count: number }[];
  cities: { label: string; count: number }[];
  pipeline: { key: string; name: string; count: number; color: string }[];
  recentLeads: { id: string; businessId: string; name: string; city: string | null; score: number | null; stage: string; stageKey: string; createdAt: string }[];
  recentSearches: { id: string; prompt: string; status: string; resultCount: number; credits: number; createdAt: string }[];
  recentCampaigns: { id: string; name: string; channel: string; status: string; stats: { total: number; sent: number; replied: number }; createdAt: string }[];
  tasks: { id: string; title: string; dueAt: string | null; business: string | null; savedLeadId: string | null }[];
  providers: { provider: string; status: string; detail: string }[];
};

const DONUT_COLORS: Record<string, string> = { HOT: '#0f766e', WARM: '#d97706', COOL: '#0284c7', COLD: '#94a3b8' };

export default function DashboardPage() {
  const { session } = useSession();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api<Dashboard>('/dashboard'),
    refetchInterval: 45_000,
  });

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-[92px]" />)}</div>
        <div className="grid gap-4 lg:grid-cols-3"><Skeleton className="h-[300px] lg:col-span-2" /><Skeleton className="h-[300px]" /></div>
      </div>
    );
  }
  if (error || !data) return <ErrorState message={(error as Error)?.message ?? 'Dashboard unavailable'} onRetry={() => refetch()} />;

  const { metrics } = data;
  const isFresh = metrics.discovered === 0;

  return (
    <div>
      <PageHeader
        title={`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}, ${session?.user.name.split(' ')[0]}`}
        description={`${data.orgName} · ${data.role.toLowerCase()} · every figure below is computed from this workspace's records.`}
        actions={
          <>
            <Link to="/map" className={buttonClass('secondary')}>
              <MapPin className="h-4 w-4" /> Map explorer
            </Link>
            <Link to="/find-leads" className={buttonClass('primary')}>
              <Search className="h-4 w-4" /> Find leads
            </Link>
          </>
        }
      />

      {isFresh ? (
        <Card className="mb-4 border-accent-200 bg-accent-50/50">
          <div className="flex flex-wrap items-center gap-4 px-5 py-4">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-white text-accent-700 shadow-card"><Sparkles className="h-5 w-5" /></span>
            <div className="min-w-[220px] flex-1">
              <p className="text-[13.5px] font-medium text-ink-900">Your workspace is empty. Start with one sentence.</p>
              <p className="mt-0.5 text-[12.5px] text-ink-600">
                Try “restaurants in Pune without a website”. You will see the parsed plan and the credit estimate before anything runs.
              </p>
            </div>
            <Link to="/find-leads"><Button size="sm">Draft a search</Button></Link>
          </div>
        </Card>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Discovered" value={formatNumber(metrics.discovered)} note="Results across all searches" icon={<Search className="h-4 w-4" />} />
        <Stat label="Saved leads" value={formatNumber(metrics.saved)} note={`${formatNumber(metrics.qualified)} qualified or beyond`} icon={<Building2 className="h-4 w-4" />} />
        <Stat label="Contacts" value={formatNumber(metrics.enrichedContacts)} note="Published emails found" icon={<Users className="h-4 w-4" />} />
        <Stat label="Credits left" value={formatNumber(metrics.creditsRemaining)} note={`${formatNumber(metrics.creditsUsed)} used lifetime`} icon={<Sparkles className="h-4 w-4" />} />
        <Stat label="Active campaigns" value={formatNumber(metrics.activeCampaigns)} note={`${formatNumber(metrics.messagesSent)} messages accepted by provider`} icon={<Mail className="h-4 w-4" />} />
        <Stat label="Reply rate" value={`${metrics.replyRate}%`} note="Replies recorded against sends" icon={<Activity className="h-4 w-4" />} />
        <Stat label="Meetings" value={formatNumber(metrics.meetings)} note={`${metrics.won} won · ${metrics.conversionRate}% close rate`} icon={<CalendarClock className="h-4 w-4" />} />
        <Stat label="Pipeline value" value={<span className="text-[18px]">Tracked per lead</span>} note="Set deal value on any saved lead" icon={<CircleDollarSign className="h-4 w-4" />} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Discovery activity" subtitle="Leads saved and searches started over the last 14 days" action={<Badge tone="neutral">Live from search records</Badge>} />
          <div className="px-3 pb-2 pt-3">
            <TrendChart
              data={data.series}
              xKey="date"
              series={[
                { key: 'leads', label: 'Leads discovered', color: '#127e67' },
                { key: 'searches', label: 'Searches', color: '#94a3b8' },
              ]}
            />
          </div>
        </Card>

        <Card>
          <CardHeader title="Lead score mix" subtitle="Distribution across discovered businesses" />
          <div className="px-2 py-2">
            <DonutChart
              data={data.scoreDistribution.map((item) => ({ name: item.category, value: item.count, color: DONUT_COLORS[item.category] ?? '#94a3b8' }))}
            />
          </div>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader title="Pipeline" subtitle="Saved leads by stage" action={<Link to="/pipeline" className="text-[12px] font-medium text-accent-700 hover:underline">Open</Link>} />
          <div className="px-4 py-4">
            {data.pipeline.every((s) => s.count === 0) ? (
              <p className="py-4 text-center text-[12.5px] text-ink-400">No saved leads yet.</p>
            ) : (
              <Funnel stages={data.pipeline.map((s) => ({ name: s.name, count: s.count, color: s.color }))} />
            )}
          </div>
        </Card>
        <Card>
          <CardHeader title="Top industries" subtitle="Across discovered businesses" />
          <div className="px-3 py-3">
            {data.industries.length > 0 ? (
              <BarsChart data={data.industries} xKey="label" valueKey="count" horizontal height={190} />
            ) : (
              <p className="py-10 text-center text-[12.5px] text-ink-400">No discovery data yet.</p>
            )}
          </div>
        </Card>
        <Card>
          <CardHeader title="Geography" subtitle="Where your results sit" />
          <div className="px-3 py-3">
            {data.cities.length > 0 ? (
              <BarsChart data={data.cities} xKey="label" valueKey="count" horizontal color="#025e73" height={190} />
            ) : (
              <p className="py-10 text-center text-[12.5px] text-ink-400">No discovery data yet.</p>
            )}
          </div>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            title="Recent leads"
            subtitle="Newest additions to your pipeline"
            action={<Link to="/leads" className="text-[12px] font-medium text-accent-700 hover:underline">View all</Link>}
          />
          {data.recentLeads.length === 0 ? (
            <EmptyState icon={<Target className="h-4 w-4" />} title="No saved leads" description="Save leads from a search or the map to start a pipeline." action={<Link to="/find-leads"><Button size="sm">Find leads</Button></Link>} />
          ) : (
            <div className="divide-y divide-ink-100">
              {data.recentLeads.map((lead) => {
                const tone = scoreTone(lead.score);
                return (
                  <Link key={lead.id} to={`/leads/${lead.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-ink-50">
                    <span className={cn('flex h-8 w-8 items-center justify-center rounded-md border text-[11px] font-semibold', tone.className)}>{lead.score ?? '—'}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium text-ink-900">{lead.name}</p>
                      <p className="truncate text-[11.5px] text-ink-500">{lead.city ?? 'Location unknown'} · {lead.stage}</p>
                    </div>
                    <span className="hidden text-[11.5px] text-ink-400 sm:block">{relativeTime(lead.createdAt)}</span>
                    <ArrowUpRight className="h-3.5 w-3.5 text-ink-300" />
                  </Link>
                );
              })}
            </div>
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Open tasks" subtitle={`${data.tasks.length} reminder${data.tasks.length === 1 ? '' : 's'}`} />
            {data.tasks.length === 0 ? (
              <p className="px-5 py-6 text-center text-[12.5px] text-ink-400">No open tasks.</p>
            ) : (
              <div className="divide-y divide-ink-100">
                {data.tasks.map((task) => (
                  <div key={task.id} className="flex items-start gap-2.5 px-5 py-2.5">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 text-ink-300" />
                    <div className="min-w-0">
                      <p className="truncate text-[12.5px] font-medium text-ink-800">{task.title}</p>
                      <p className="text-[11px] text-ink-400">
                        {task.business ?? 'General'} {task.dueAt ? `· due ${relativeTime(task.dueAt)}` : ''}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title="Provider health" subtitle="Configured integrations only" />
            <div className="space-y-2.5 px-5 py-4">
              {data.providers.map((provider) => (
                <div key={provider.provider} className="flex items-start gap-2">
                  <span className={cn('mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full', provider.status === 'LIVE' ? 'bg-emerald-500' : provider.status === 'DEGRADED' ? 'bg-amber-500' : 'bg-ink-300')} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-[12px] font-medium text-ink-800">{provider.provider}</p>
                      <span className="shrink-0 text-[10.5px] uppercase tracking-wide text-ink-400">{provider.status.replace('_', ' ')}</span>
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-ink-400">{provider.detail}</p>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Recent searches" subtitle="Plan, status and what it cost" />
          {data.recentSearches.length === 0 ? (
            <p className="px-5 py-8 text-center text-[12.5px] text-ink-400">No searches yet.</p>
          ) : (
            <div className="divide-y divide-ink-100">
              {data.recentSearches.map((search) => (
                <Link key={search.id} to={`/find-leads/${search.id}`} className="block px-5 py-3 hover:bg-ink-50">
                  <div className="flex items-start justify-between gap-3">
                    <p className="line-clamp-2 text-[12.5px] text-ink-800">{search.prompt}</p>
                    <Badge tone={search.status === 'COMPLETED' ? 'success' : search.status === 'FAILED' ? 'danger' : 'info'}>{search.status.toLowerCase()}</Badge>
                  </div>
                  <p className="mt-1 text-[11px] text-ink-400">
                    {search.resultCount} leads · {search.credits} credits · {relativeTime(search.createdAt)}
                  </p>
                </Link>
              ))}
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="Recent campaigns" subtitle="Delivery counts come from provider events" action={<Link to="/campaigns" className="text-[12px] font-medium text-accent-700 hover:underline">View all</Link>} />
          {data.recentCampaigns.length === 0 ? (
            <p className="px-5 py-8 text-center text-[12.5px] text-ink-400">No campaigns yet.</p>
          ) : (
            <div className="divide-y divide-ink-100">
              {data.recentCampaigns.map((campaign) => {
                const sentRate = campaign.stats.total > 0 ? (campaign.stats.sent / campaign.stats.total) * 100 : 0;
                return (
                  <Link key={campaign.id} to={`/campaigns/${campaign.id}`} className="block px-5 py-3 hover:bg-ink-50">
                    <div className="flex items-center justify-between gap-3">
                      <p className="truncate text-[12.5px] font-medium text-ink-800">{campaign.name}</p>
                      <Badge tone={campaign.status === 'COMPLETED' ? 'success' : campaign.status === 'PAUSED' ? 'warning' : 'info'}>{campaign.status.toLowerCase()}</Badge>
                    </div>
                    <p className="mt-1 text-[11px] text-ink-400">{campaign.channel} · {campaign.stats.sent}/{campaign.stats.total} sent · {campaign.stats.replied} replied</p>
                    <Progress value={sentRate} className="mt-2" tone="accent" />
                  </Link>
                );
              })}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

void signalLabel;
