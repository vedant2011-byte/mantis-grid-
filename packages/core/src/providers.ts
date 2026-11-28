import { env } from './env.js';
import { haversineKm } from '@grid/shared';

export type ProviderBusiness = {
  provider: string;
  providerId: string;
  name: string;
  industry?: string | null;
  category?: string | null;
  description?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  postalCode?: string | null;
  lat?: number | null;
  lng?: number | null;
  website?: string | null;
  phone?: string | null;
  email?: string | null;
  rating?: number | null;
  reviewCount?: number | null;
  hours?: string | null;
  /** False when the source cannot report a website at all (absence is not evidence of no website). */
  websiteKnown?: boolean;
  raw: Record<string, unknown>;
};

export type ProviderSearchParams = {
  term: string;
  lat: number;
  lng: number;
  radiusKm: number;
  limit: number;
  city?: string | null;
  country?: string | null;
};

export type ProviderSearchOutcome = {
  provider: string;
  results: ProviderBusiness[];
  error?: string;
  ms: number;
  live: boolean;
};

export interface DiscoveryProvider {
  id: string;
  label: string;
  /** True when the provider can perform real, live lookups right now. */
  isConfigured(): boolean;
  search(params: ProviderSearchParams): Promise<ProviderBusiness[]>;
  healthCheck(): Promise<{ ok: boolean; detail: string; latencyMs?: number }>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    public provider: string,
    public retryable = true,
  ) {
    super(message);
  }
}

const UA = 'MantisGridBot/1.0 (business lead discovery; https://github.com/mantis-grid)';

/**
 * Read and parse a JSON body under its own deadline. The fetch timeout only
 * covers headers, so a provider that sends headers and then stalls on the body
 * would otherwise hold the run open indefinitely.
 */
export async function readJsonWithTimeout<T>(response: Response, ms = 10000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Response body timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  try {
    return (await Promise.race([response.json() as Promise<T>, timeout])) as T;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'User-Agent': UA,
        Accept: init.headers && 'Accept' in (init.headers as Record<string, string>) ? '' : '*/*',
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Normalise a website value to a lowercase absolute URL without tracking params. */
export function normalizeWebsite(value?: string | null): string | null {
  if (!value) return null;
  let raw = value.trim();
  if (!raw || raw === '-' || /^(n\/a|none|null)$/i.test(raw)) return null;
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  try {
    const url = new URL(raw);
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid)/i.test(key)) url.searchParams.delete(key);
    }
    if (url.pathname === '/' && !url.search) return `${url.protocol}//${url.hostname.toLowerCase()}`;
    return url.toString();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// OpenStreetMap Overpass - live, keyless discovery
// ---------------------------------------------------------------------------

type TagFilter = { key: string; value?: string };

/** Public Overpass mirrors tried in order when the primary endpoint is overloaded. */
const OVERPASS_MIRRORS = [
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const OSM_FILTERS: { match: RegExp; filters: TagFilter[] }[] = [
  { match: /restaurant|cafe|fast_food|dhaba|eatery|food/i, filters: [{ key: 'amenity', value: 'restaurant|cafe|fast_food' }] },
  { match: /dental/i, filters: [{ key: 'amenity', value: 'dentist' }, { key: 'healthcare', value: 'dentist' }] },
  { match: /health|clinic|hospital|doctor|physio/i, filters: [{ key: 'amenity', value: 'clinic|hospital|doctors' }] },
  { match: /gym|fitness|yoga|pilates/i, filters: [{ key: 'leisure', value: 'fitness_centre|sports_centre' }] },
  { match: /hotel|resort|guest|homestay/i, filters: [{ key: 'tourism', value: 'hotel|guest_house|resort|apartment' }] },
  { match: /salon|spa|beauty|barber/i, filters: [{ key: 'shop', value: 'beauty|hairdresser' }, { key: 'leisure', value: 'spa' }] },
  { match: /manufactur|factory/i, filters: [{ key: 'man_made', value: 'works' }, { key: 'building', value: 'industrial' }] },
  { match: /software|saas|it |information technology|tech/i, filters: [{ key: 'office', value: 'it|company|software' }] },
  { match: /construction|builder|contractor/i, filters: [{ key: 'office', value: 'construction|company' }] },
  { match: /real estate|property|builder/i, filters: [{ key: 'office', value: 'estate_agent' }] },
  { match: /bakery|cake|patisserie/i, filters: [{ key: 'shop', value: 'bakery|pastry' }] },
  { match: /retail|shop|store|boutique/i, filters: [{ key: 'shop', value: 'clothes|supermarket|convenience|department_store' }] },
  { match: /legal|lawyer|advocate/i, filters: [{ key: 'office', value: 'lawyer' }] },
  { match: /account|chartered|tax/i, filters: [{ key: 'office', value: 'accountant|tax_advisor' }] },
  { match: /travel|tour/i, filters: [{ key: 'office', value: 'travel_agent' }] },
  { match: /education|school|college|coaching|tuition/i, filters: [{ key: 'amenity', value: 'school|college|language_school' }] },
  { match: /logistics|transport/i, filters: [{ key: 'office', value: 'logistics|company' }] },
  { match: /automotive|car|garage/i, filters: [{ key: 'shop', value: 'car|car_repair|car_parts' }] },
  { match: /interior/i, filters: [{ key: 'shop', value: 'interior_decoration|furniture' }] },
  { match: /photograph/i, filters: [{ key: 'shop', value: 'photo|photography' }, { key: 'craft', value: 'photographer' }] },
];

function osmFiltersFor(term: string): TagFilter[] {
  for (const entry of OSM_FILTERS) if (entry.match.test(term)) return entry.filters;
  return [{ key: 'office' }, { key: 'shop' }];
}

function pickTag(tags: Record<string, string>, keys: string[]): string | null {
  for (const key of keys) if (tags[key]) return tags[key];
  return null;
}

function buildAddress(tags: Record<string, string>): string | null {
  const parts = [
    [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' '),
    tags['addr:suburb'],
    tags['addr:city'] ?? tags['addr:town'] ?? tags['addr:village'],
    tags['addr:postcode'],
  ].filter((part) => part && part.trim().length > 0);
  return parts.length ? parts.join(', ') : null;
}

export class OverpassProvider implements DiscoveryProvider {
  id = 'overpass';
  label = 'OpenStreetMap (live)';

  isConfigured() {
    return env.enableOverpass;
  }

  async search(params: ProviderSearchParams): Promise<ProviderBusiness[]> {
    const filters = osmFiltersFor(params.term);
    const selector = (filter: TagFilter) => {
      const key = filter.key;
      const value = filter.value ? `~"^(${filter.value})$"` : '';
      return `nwr["${key}"${value}](around:${Math.round(params.radiusKm * 1000)},${params.lat},${params.lng});`;
    };
    const query = `[out:json][timeout:30];\n(\n${filters.map(selector).join('\n')}\n);\nout center tags ${Math.min(200, params.limit * 3)};`;

    let lastError = '';
    const startedAt = Date.now();
    const ENDPOINT_BUDGET_MS = 22_000;
    const endpoints = [...new Set([env.overpassUrl, ...OVERPASS_MIRRORS])];
    for (const endpoint of endpoints) {
      // Do not start another mirror once the whole provider budget is spent.
      if (Date.now() - startedAt > ENDPOINT_BUDGET_MS) break;
      const host = (() => {
        try {
          return new URL(endpoint).host;
        } catch {
          return endpoint;
        }
      })();
      let endpointFailed = false;
      for (let attempt = 0; attempt < 1 && !endpointFailed; attempt++) {
        try {
          const response = await fetchWithTimeout(
            endpoint,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({ data: query }).toString(),
            },
            12000,
          );
          if ([429, 502, 503, 504].includes(response.status)) {
            lastError = `Overpass HTTP ${response.status} (${host})`;
            await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
            continue;
          }
          if (!response.ok) {
            lastError = `Overpass HTTP ${response.status} (${host})`;
            endpointFailed = true;
            break;
          }
        const body = await readJsonWithTimeout<{
          elements?: { type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }[];
        }>(response, 10_000);
        const results: ProviderBusiness[] = [];
        for (const element of body.elements ?? []) {
          const tags = element.tags ?? {};
          const name = tags.name ?? tags['name:en'];
          if (!name) continue;
          const lat = element.lat ?? element.center?.lat ?? null;
          const lng = element.lon ?? element.center?.lon ?? null;
          const website = normalizeWebsite(tags.website ?? tags['contact:website'] ?? tags.url);
          const phone = tags.phone ?? tags['contact:phone'] ?? tags['phone:mobile'] ?? null;
          results.push({
            provider: this.id,
            providerId: `${element.type}/${element.id}`,
            name,
            industry: params.term,
            category: tags.amenity ?? tags.shop ?? tags.office ?? tags.tourism ?? tags.leisure ?? tags.craft ?? null,
            description: tags.description ?? null,
            address: buildAddress(tags),
            city: tags['addr:city'] ?? tags['addr:town'] ?? tags['addr:village'] ?? params.city ?? null,
            state: tags['addr:state'] ?? null,
            country: tags['addr:country'] ?? params.country ?? null,
            postalCode: tags['addr:postcode'] ?? null,
            lat,
            lng,
            website,
            phone,
            email: tags.email ?? tags['contact:email'] ?? null,
            rating: null,
            reviewCount: null,
            hours: tags.opening_hours ?? null,
            raw: { osmType: element.type, osmId: element.id, tags },
          });
        }
          return results;
        } catch (error) {
          lastError = error instanceof Error ? error.message : 'Unknown provider error';
          if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
        }
      }
    }
    throw new ProviderError(lastError || 'Overpass request failed', 'overpass');
  }

  async healthCheck() {
    const started = Date.now();
    try {
      const response = await fetchWithTimeout(`${env.overpassUrl}?data=${encodeURIComponent('[out:json];node(1);out;')}`, {}, 10000);
      return {
        ok: response.ok,
        detail: response.ok ? 'Overpass answered a probe query.' : `HTTP ${response.status}`,
        latencyMs: Date.now() - started,
      };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : 'unreachable' };
    }
  }
}

// ---------------------------------------------------------------------------
// Google Places - enabled only when a key is present
// ---------------------------------------------------------------------------

export class GooglePlacesProvider implements DiscoveryProvider {
  id = 'google_places';
  label = 'Google Places';

  isConfigured() {
    return !!env.googleMapsApiKey;
  }

  async search(params: ProviderSearchParams): Promise<ProviderBusiness[]> {
    if (!this.isConfigured()) throw new ProviderError('Google Places key not configured', 'google_places', false);
    const response = await fetchWithTimeout('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': env.googleMapsApiKey,
        'X-Goog-FieldMask':
          'places.id,places.displayName,places.formattedAddress,places.location,places.websiteUri,places.nationalPhoneNumber,places.internationalPhoneNumber,places.rating,places.userRatingCount,places.primaryTypeDisplayName,places.regularOpeningHours,places.businessStatus',
      },
      body: JSON.stringify({
        textQuery: `${params.term} in ${params.city ?? `${params.lat},${params.lng}`}`,
        maxResultCount: Math.min(20, params.limit),
        locationBias: {
          circle: { center: { latitude: params.lat, longitude: params.lng }, radius: Math.min(50_000, params.radiusKm * 1000) },
        },
      }),
    });
    if (!response.ok) {
      throw new ProviderError(`Google Places HTTP ${response.status}`, 'google_places', response.status >= 500);
    }
    const body = (await response.json()) as {
      places?: {
        id: string;
        displayName?: { text: string };
        formattedAddress?: string;
        location?: { latitude: number; longitude: number };
        websiteUri?: string;
        nationalPhoneNumber?: string;
        internationalPhoneNumber?: string;
        rating?: number;
        userRatingCount?: number;
        primaryTypeDisplayName?: { text: string };
        regularOpeningHours?: { weekdayDescriptions?: string[] };
        businessStatus?: string;
      }[];
    };
    return (body.places ?? []).map((place) => ({
      provider: this.id,
      providerId: place.id,
      name: place.displayName?.text ?? 'Unknown business',
      industry: params.term,
      category: place.primaryTypeDisplayName?.text ?? null,
      address: place.formattedAddress ?? null,
      city: params.city ?? null,
      country: params.country ?? null,
      lat: place.location?.latitude ?? null,
      lng: place.location?.longitude ?? null,
      website: normalizeWebsite(place.websiteUri),
      phone: place.nationalPhoneNumber ?? place.internationalPhoneNumber ?? null,
      email: null,
      rating: place.rating ?? null,
      reviewCount: place.userRatingCount ?? null,
      hours: place.regularOpeningHours?.weekdayDescriptions?.join('; ') ?? null,
      raw: { ...place, businessStatus: place.businessStatus },
    }));
  }

  async healthCheck() {
    return {
      ok: this.isConfigured(),
      detail: this.isConfigured() ? 'API key present; calls are billed by Google.' : 'GOOGLE_MAPS_API_KEY missing.',
    };
  }
}

const overpass = new OverpassProvider();
const googlePlaces = new GooglePlacesProvider();

// ---------------------------------------------------------------------------
// Photon (Komoot) - keyless OSM POI search used when Overpass is unreachable.
// It reports identity and location only, never website/phone, so it must not be
// treated as evidence that a business has no website.
// ---------------------------------------------------------------------------

export class PhotonProvider implements DiscoveryProvider {
  id = 'photon';
  label = 'OpenStreetMap POI search (Photon)';

  isConfigured() {
    return true;
  }

  async search(params: ProviderSearchParams): Promise<ProviderBusiness[]> {
    const tags = osmFiltersFor(params.term).slice(0, 2);
    const results: ProviderBusiness[] = [];
    let lastError = '';

    for (const filter of tags) {
      const value = (filter.value ?? '').split('|')[0];
      const buildUrl = (withTag: boolean) => {
        const url = new URL('https://photon.komoot.io/api/');
        url.searchParams.set('q', params.term);
        url.searchParams.set('limit', String(Math.min(50, Math.max(5, params.limit))));
        url.searchParams.set('lang', 'en');
        url.searchParams.set('lat', String(params.lat));
        url.searchParams.set('lon', String(params.lng));
        if (withTag) url.searchParams.set('osm_tag', `${filter.key}:${value}`);
        return url.toString();
      };
      try {
        let response = await fetchWithTimeout(buildUrl(true), {}, 12_000);
        if (response.status === 400) {
          // Photon rejects osm_tag values it does not recognise; retry as a plain query.
          response = await fetchWithTimeout(buildUrl(false), {}, 12_000);
        }
        if (!response.ok) {
          lastError = `Photon HTTP ${response.status}`;
          continue;
        }
        const body = await readJsonWithTimeout<{
          features?: {
            geometry?: { coordinates?: [number, number] };
            properties?: Record<string, string | number | undefined>;
          }[];
        }>(response, 8_000);
        for (const feature of body.features ?? []) {
          const p = feature.properties ?? {};
          const coords = feature.geometry?.coordinates;
          const name = typeof p.name === 'string' ? p.name.trim() : null;
          if (!name || !coords) continue;
          // A plain Photon query ignores lat/lon, so enforce the requested radius. Without
          // this a fallback search for "restaurant in Pune" returns restaurants worldwide.
          const distanceKm = haversineKm({ lat: params.lat, lng: params.lng }, { lat: coords[1], lng: coords[0] });
          if (!Number.isFinite(distanceKm) || distanceKm > params.radiusKm * 1.25) continue;
          // Generic OSM labels such as a POI literally named "Restaurant" carry no identity.
          const genericLabels = new Set([params.term.toLowerCase(), ...(params.term.toLowerCase().split(/\s+/) ?? [])]);
          if (genericLabels.has(name.toLowerCase())) continue;
          const street = [p.housenumber, p.street].filter(Boolean).join(' ');
          results.push({
            provider: this.id,
            providerId: `${p.osm_type ?? 'node'}/${p.osm_id ?? name}`,
            name,
            industry: params.term,
            category: typeof p.osm_value === 'string' ? p.osm_value : null,
            description: null,
            address: street || null,
            city: (p.city as string | undefined) ?? params.city ?? null,
            state: (p.state as string | undefined) ?? null,
            country: (p.country as string | undefined) ?? params.country ?? null,
            postalCode: typeof p.postcode === 'string' ? p.postcode : null,
            lat: coords[1] ?? null,
            lng: coords[0] ?? null,
            website: null,
            phone: null,
            email: null,
            rating: null,
            reviewCount: null,
            hours: null,
            websiteKnown: false,
            raw: { osmType: p.osm_type ?? null, osmId: p.osm_id ?? null, osmKey: p.osm_key ?? null, osmValue: p.osm_value ?? null },
          });
        }
      } catch (error) {
        lastError = error instanceof Error ? error.message : 'Photon request failed';
      }
    }

    if (results.length === 0 && lastError) throw new ProviderError(lastError, this.id);
    return results;
  }

  async healthCheck() {
    const started = Date.now();
    try {
      const response = await fetchWithTimeout('https://photon.komoot.io/api/?q=pune&limit=1', {}, 10000);
      return {
        ok: response.ok,
        detail: response.ok ? 'Photon answered a probe query.' : `HTTP ${response.status}`,
        latencyMs: Date.now() - started,
      };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : 'unreachable' };
    }
  }
}

const photon = new PhotonProvider();

export function discoveryProviders(): DiscoveryProvider[] {
  return [overpass, photon, googlePlaces];
}

export function configuredProviders(): DiscoveryProvider[] {
  return discoveryProviders().filter((p) => p.isConfigured());
}

// ---------------------------------------------------------------------------
// Geocoding (used to turn a city name into a real search centre)
// ---------------------------------------------------------------------------

const geocodeCache = new Map<string, { lat: number; lng: number; displayName: string } | null>();

export async function geocode(place: string): Promise<{ lat: number; lng: number; displayName: string } | null> {
  const key = place.trim().toLowerCase();
  if (geocodeCache.has(key)) return geocodeCache.get(key) ?? null;
  try {
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('limit', '1');
    url.searchParams.set('q', place);
    const response = await fetchWithTimeout(url.toString(), {}, 12000);
    if (!response.ok) {
      geocodeCache.set(key, null);
      return null;
    }
    const rows = (await response.json()) as { lat: string; lon: string; display_name: string }[];
    const first = rows[0];
    const value = first ? { lat: Number(first.lat), lng: Number(first.lon), displayName: first.display_name } : null;
    geocodeCache.set(key, value);
    return value;
  } catch {
    geocodeCache.set(key, null);
    return null;
  }
}
