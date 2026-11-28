import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowUpRight, Sparkles } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatDate, formatNumber } from '@/lib/utils';
import { Badge, buttonClass, Card, CardHeader, ErrorState, PageHeader, Skeleton, Stat } from '@/components/ui';
import { BarsChart } from '@/components/charts';

type Credits = {
  balance: number;
  lifetimeGranted: number;
  lifetimeUsed: number;
  costs: { lead: number; websiteAnalysis: number; enrichmentStandard: number; enrichmentAdvanced: number; aiOperation: number };
  usage: { operation: string; credits: number; count: number }[];
  transactions: { id: string; operation: string; amount: number; type: string; balanceAfter: number; note: string | null; createdAt: string }[];
};

export default function CreditsPage() {
  const credits = useQuery({ queryKey: ['credits'], queryFn: () => api<Credits>('/credits') });

  if (credits.isLoading) return <div className="space-y-4"><Skeleton className="h-8 w-48" /><div className="grid gap-3 sm:grid-cols-3">{Array.from({ length: 3 }).map((_, index) => <Skeleton key={index} className="h-24" />)}</div></div>;
  if (credits.error || !credits.data) return <ErrorState message={(credits.error as Error)?.message ?? 'Credits unavailable'} onRetry={() => credits.refetch()} />;

  const data = credits.data;
  const usageRows = data.usage.map((row) => ({ label: row.operation.replace(/_/g, ' ').toLowerCase(), credits: row.credits }));

  return (
    <div>
      <PageHeader
        title="Credits"
        description="Every debit is written to an append-only ledger with a running balance. Charges are atomic and idempotent — a retried job never charges twice."
        actions={<Link to="/billing" className={buttonClass('primary')}>Buy credits</Link>}
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Balance" value={formatNumber(data.balance)} note="Available now" icon={<Sparkles className="h-4 w-4" />} />
        <Stat label="Granted lifetime" value={formatNumber(data.lifetimeGranted)} note="Signup grant, plans and adjustments" icon={<ArrowUpRight className="h-4 w-4" />} />
        <Stat label="Used lifetime" value={formatNumber(data.lifetimeUsed)} note="All metered operations" icon={<ArrowDownRight className="h-4 w-4" />} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader title="Price per operation" subtitle="Fixed and published" />
          <div className="space-y-2 px-5 py-4 text-[12.5px]">
            {[
              ['Discovery, per saved lead', data.costs.lead],
              ['Website analysis', data.costs.websiteAnalysis],
              ['Standard enrichment', data.costs.enrichmentStandard],
              ['Advanced enrichment', data.costs.enrichmentAdvanced],
              ['AI operation', data.costs.aiOperation],
            ].map(([label, cost]) => (
              <div key={String(label)} className="flex items-center justify-between border-b border-ink-100 pb-1.5 last:border-0">
                <span className="text-ink-600">{label}</span>
                <span className="font-medium text-ink-900">{cost} credits</span>
              </div>
            ))}
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader title="Where credits went" subtitle="Grouped by metered operation" />
          <div className="px-3 py-3">
            {usageRows.length === 0 ? (
              <p className="px-2 py-12 text-center text-[12.5px] text-ink-400">No credits spent yet.</p>
            ) : (
              <BarsChart data={usageRows} xKey="label" valueKey="credits" horizontal height={200} />
            )}
          </div>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader title="Ledger" subtitle="Newest first, with the balance after each entry" />
        {data.transactions.length === 0 ? (
          <p className="px-5 py-8 text-center text-[12.5px] text-ink-400">No transactions yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Operation</th>
                  <th>Note</th>
                  <th className="w-24">Amount</th>
                  <th className="w-28">Balance</th>
                  <th className="w-32">When</th>
                </tr>
              </thead>
              <tbody>
                {data.transactions.map((transaction) => (
                  <tr key={transaction.id}>
                    <td><Badge tone={transaction.type === 'SPEND' ? 'neutral' : 'success'}>{transaction.operation.toLowerCase().replace(/_/g, ' ')}</Badge></td>
                    <td className="max-w-[320px] truncate text-[12px] text-ink-600">{transaction.note ?? '—'}</td>
                    <td className={cn('text-[12.5px] font-medium tabular-nums', transaction.amount < 0 ? 'text-ink-800' : 'text-emerald-700')}>
                      {transaction.amount > 0 ? '+' : ''}{transaction.amount}
                    </td>
                    <td className="text-[12.5px] tabular-nums text-ink-600">{transaction.balanceAfter}</td>
                    <td className="text-[11.5px] text-ink-500">{formatDate(transaction.createdAt, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
