import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CircleMarker, MapContainer, Popup, TileLayer } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import { MapPin, Search } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, scoreTone, signalLabel } from '@/lib/utils';
import { Badge, Button, Card, CardHeader, ErrorState, PageHeader, Select, Skeleton } from '@/components/ui';
import { BusinessPeek } from '@/components/BusinessPeek';

type Pin = {
  id: string;
  name: string;
  city: string | null;
  lat: number;
  lng: number;
  industry: string | null;
  website: string | null;
  websiteStatus: string;
  score: number | null;
  signals: string[];
  saved: boolean;
};

export default function MapExplorerPage() {
  const [signal, setSignal] = useState('');
  const [websiteStatus, setWebsiteStatus] = useState('');
  const [minScore, setMinScore] = useState('');
  const [peek, setPeek] = useState<string | null>(null);

  const pins = useQuery({
    queryKey: ['map-pins', signal, websiteStatus, minScore],
    queryFn: () => {
      const params = new URLSearchParams();
      if (signal) params.set('signal', signal);
      if (websiteStatus) params.set('websiteStatus', websiteStatus);
      if (minScore) params.set('minScore', minScore);
      return api<{ pins: Pin[]; count: number }>(`/map/pins?${params.toString()}`);
    },
  });

  const visible = pins.data?.pins ?? [];
  const center = useMemo<[number, number]>(() => {
    if (visible.length === 0) return [20.5937, 78.9629];
    const lat = visible.reduce((sum, pin) => sum + pin.lat, 0) / visible.length;
    const lng = visible.reduce((sum, pin) => sum + pin.lng, 0) / visible.length;
    return [lat, lng];
  }, [visible]);

  return (
    <div>
      <PageHeader
        title="Map explorer"
        description="Every discovered business with coordinates, coloured by lead score. Nothing here is simulated — pins come from provider results and imports."
        actions={<Badge tone="neutral">{visible.length} plotted</Badge>}
      />

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-4 py-2.5">
            <Select value={signal} onChange={(event) => setSignal(event.target.value)} className="h-8 w-[160px] py-0 text-[12px]">
              <option value="">Any signal</option>
              {['NO_WEBSITE', 'BROKEN_WEBSITE', 'POOR_WEBSITE', 'NO_SSL', 'NOT_MOBILE_FRIENDLY', 'NO_ANALYTICS'].map((type) => (
                <option key={type} value={type}>{signalLabel(type)}</option>
              ))}
            </Select>
            <Select value={websiteStatus} onChange={(event) => setWebsiteStatus(event.target.value)} className="h-8 w-[140px] py-0 text-[12px]">
              <option value="">Any website</option>
              <option value="MISSING">No website</option>
              <option value="BROKEN">Broken</option>
              <option value="PRESENT">Has website</option>
            </Select>
            <Select value={minScore} onChange={(event) => setMinScore(event.target.value)} className="h-8 w-[130px] py-0 text-[12px]">
              <option value="">Any score</option>
              <option value="75">75+</option>
              <option value="55">55+</option>
              <option value="35">35+</option>
            </Select>
            <span className="ml-auto flex items-center gap-2 text-[11.5px] text-ink-400">
              <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-emerald-600" /> hot</span>
              <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-amber-500" /> warm</span>
              <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-sky-500" /> cool</span>
              <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-ink-400" /> cold</span>
            </span>
          </div>
          {pins.isLoading ? (
            <Skeleton className="h-[520px] rounded-none" />
          ) : pins.error ? (
            <div className="p-4"><ErrorState message={(pins.error as Error).message} onRetry={() => pins.refetch()} /></div>
          ) : (
            <MapContainer center={center} zoom={visible.length > 0 ? 9 : 4} className="h-[520px] w-full" scrollWheelZoom>
              <TileLayer
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              {visible.map((pin) => {
                const tone = scoreTone(pin.score);
                const color = pin.score === null ? '#94a3b8' : pin.score >= 75 ? '#0f766e' : pin.score >= 55 ? '#d97706' : pin.score >= 35 ? '#0284c7' : '#94a3b8';
                return (
                  <CircleMarker key={pin.id} center={[pin.lat, pin.lng]} radius={pin.saved ? 9 : 6} pathOptions={{ color, fillColor: color, fillOpacity: 0.75, weight: 2 }}>
                    <Popup>
                      <div className="min-w-[190px]">
                        <p className="text-[13px] font-semibold text-ink-900">{pin.name}</p>
                        <p className="text-[11.5px] text-ink-500">{[pin.industry, pin.city].filter(Boolean).join(' · ') || '—'}</p>
                        <p className={cn('mt-1 inline-flex rounded border px-1.5 py-0.5 text-[11px] font-medium', tone.className)}>Score {pin.score ?? '—'} · {tone.label}</p>
                        <p className="mt-1 text-[11px] text-ink-500">{pin.signals.length > 0 ? pin.signals.map(signalLabel).join(', ') : 'No signals recorded'}</p>
                        <button className="mt-2 text-[11.5px] font-medium text-accent-700 hover:underline" onClick={() => setPeek(pin.id)}>
                          Open full profile →
                        </button>
                      </div>
                    </Popup>
                  </CircleMarker>
                );
              })}
            </MapContainer>
          )}
        </Card>

        <Card className="flex max-h-[600px] flex-col">
          <CardHeader title="Plotted businesses" subtitle="Closest results first in this list" />
          <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-ink-100">
            {visible.length === 0 ? (
              <div className="px-5 py-12 text-center">
                <MapPin className="mx-auto mb-2 h-5 w-5 text-ink-300" />
                <p className="text-[12.5px] text-ink-500">No geocoded businesses yet. Run a search to populate the map.</p>
              </div>
            ) : (
              visible.map((pin) => {
                const tone = scoreTone(pin.score);
                return (
                  <button key={pin.id} onClick={() => setPeek(pin.id)} className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left hover:bg-ink-50">
                    <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-md border text-[11px] font-semibold', tone.className)}>{pin.score ?? '—'}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-medium text-ink-900">{pin.name}</span>
                      <span className="block truncate text-[11px] text-ink-500">{pin.city ?? 'Unknown city'} · {pin.signals.length} signals</span>
                    </span>
                    {pin.saved ? <Badge tone="success" className="text-[10px]">saved</Badge> : null}
                  </button>
                );
              })
            )}
          </div>
        </Card>
      </div>

      <p className="mt-3 flex items-center gap-1.5 text-[11.5px] text-ink-400">
        <Search className="h-3 w-3" /> Tiles by OpenStreetMap. Google Maps is used only when GOOGLE_MAPS_API_KEY is configured for discovery.
      </p>

      <BusinessPeek businessId={peek} open={!!peek} onClose={() => setPeek(null)} onChanged={() => void pins.refetch()} />
    </div>
  );
}
