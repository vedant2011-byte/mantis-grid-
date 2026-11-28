import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

const AXIS = { stroke: '#98a2ad', fontSize: 11, tickLine: false, axisLine: false } as const;
const GRID = { stroke: '#eef0f2', strokeDasharray: '0' } as const;

export function TrendChart({ data, xKey, series }: { data: Record<string, string | number>[]; xKey: string; series: { key: string; label: string; color: string }[] }) {
  return (
    <ResponsiveContainer width="100%" height={220}>
      <AreaChart data={data} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
        <defs>
          {series.map((s) => (
            <linearGradient key={s.key} id={`grad-${s.key}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color} stopOpacity={0.18} />
              <stop offset="100%" stopColor={s.color} stopOpacity={0} />
            </linearGradient>
          ))}
        </defs>
        <CartesianGrid {...GRID} vertical={false} />
        <XAxis dataKey={xKey} {...AXIS} tickFormatter={(v: string) => v.slice(5)} />
        <YAxis {...AXIS} allowDecimals={false} />
        <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, borderColor: '#dde1e5' }} />
        {series.map((s) => (
          <Area key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={s.color} strokeWidth={2} fill={`url(#grad-${s.key})`} />
        ))}
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function BarsChart({ data, xKey, valueKey, color = '#127e67', height = 200, horizontal }: { data: Record<string, string | number>[]; xKey: string; valueKey: string; color?: string; height?: number; horizontal?: boolean }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} layout={horizontal ? 'vertical' : 'horizontal'} margin={{ top: 8, right: 12, left: horizontal ? 8 : -18, bottom: 0 }}>
        <CartesianGrid {...GRID} vertical={horizontal} horizontal={!horizontal} />
        {horizontal ? (
          <>
            <XAxis type="number" {...AXIS} allowDecimals={false} />
            <YAxis type="category" dataKey={xKey} {...AXIS} width={120} />
          </>
        ) : (
          <>
            <XAxis dataKey={xKey} {...AXIS} />
            <YAxis {...AXIS} allowDecimals={false} />
          </>
        )}
        <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, borderColor: '#dde1e5' }} />
        <Bar dataKey={valueKey} fill={color} radius={[4, 4, 0, 0]} maxBarSize={38} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function DonutChart({ data, height = 210 }: { data: { name: string; value: number; color: string }[]; height?: number }) {
  const total = data.reduce((sum, item) => sum + item.value, 0);
  if (total === 0) {
    return <div className="flex h-[210px] items-center justify-center text-[13px] text-ink-400">No scored leads yet</div>;
  }
  return (
    <ResponsiveContainer width="100%" height={height}>
      <PieChart>
        <Pie data={data} dataKey="value" nameKey="name" innerRadius={54} outerRadius={78} paddingAngle={2} strokeWidth={0}>
          {data.map((item) => (
            <Cell key={item.name} fill={item.color} />
          ))}
        </Pie>
        <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, borderColor: '#dde1e5' }} />
        <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, color: '#4d545e' }} />
      </PieChart>
    </ResponsiveContainer>
  );
}

export function Sparkline({ data, dataKey = 'value', color = '#127e67' }: { data: { value: number }[]; dataKey?: string; color?: string }) {
  return (
    <ResponsiveContainer width="100%" height={36}>
      <LineChart data={data}>
        <Line type="monotone" dataKey={dataKey} stroke={color} strokeWidth={1.5} dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

export function Funnel({ stages }: { stages: { name: string; count: number; color: string }[] }) {
  const max = Math.max(1, ...stages.map((s) => s.count));
  return (
    <div className="space-y-2.5">
      {stages.map((stage) => (
        <div key={stage.name} className="flex items-center gap-3">
          <span className="w-32 shrink-0 truncate text-[12.5px] text-ink-600">{stage.name}</span>
          <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-ink-100">
            <div className="h-full rounded-full bg-ink-800" style={{ width: `${(stage.count / max) * 100}%`, opacity: 0.35 + 0.65 * (stage.count / max) }} />
          </div>
          <span className="w-8 text-right text-[12.5px] font-medium tabular-nums text-ink-800">{stage.count}</span>
        </div>
      ))}
    </div>
  );
}
