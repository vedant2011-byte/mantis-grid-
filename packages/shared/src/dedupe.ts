export type CandidateForDedupe = {
  name: string;
  website?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  lat?: number | null;
  lng?: number | null;
};

export function normaliseName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(pvt|private|ltd|limited|llp|inc|llc|co|company|the|and)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normaliseDomain(website?: string | null): string | null {
  if (!website) return null;
  try {
    const withProtocol = /^https?:\/\//i.test(website) ? website : `https://${website}`;
    const host = new URL(withProtocol).hostname.toLowerCase().replace(/^www\./, '');
    const blocked = ['facebook.com', 'instagram.com', 'linktr.ee', 'twitter.com', 'x.com', 'wa.me', 't.me'];
    if (blocked.some((b) => host === b || host.endsWith(`.${b}`))) return null;
    return host;
  } catch {
    return null;
  }
}

export function normalisePhone(phone?: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return null;
  return digits.slice(-10);
}

/** Token Jaccard similarity with a length penalty; deterministic and cheap. */
export function nameSimilarity(a: string, b: string): number {
  const tokensA = new Set(normaliseName(a).split(' ').filter(Boolean));
  const tokensB = new Set(normaliseName(b).split(' ').filter(Boolean));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let intersection = 0;
  for (const t of tokensA) if (tokensB.has(t)) intersection += 1;
  const union = new Set([...tokensA, ...tokensB]).size;
  return intersection / union;
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export type DuplicateVerdict = { duplicate: boolean; reason: string; confidence: number };

export function compareCandidates(a: CandidateForDedupe, b: CandidateForDedupe): DuplicateVerdict {
  const domainA = normaliseDomain(a.website);
  const domainB = normaliseDomain(b.website);
  if (domainA && domainB && domainA === domainB) {
    return { duplicate: true, reason: 'same_website_domain', confidence: 0.98 };
  }

  const phoneA = normalisePhone(a.phone);
  const phoneB = normalisePhone(b.phone);
  if (phoneA && phoneB && phoneA === phoneB) {
    return { duplicate: true, reason: 'same_phone', confidence: 0.92 };
  }

  const similarity = nameSimilarity(a.name, b.name);
  if (similarity < 0.6) return { duplicate: false, reason: 'different_names', confidence: 0 };

  const cityA = (a.city ?? '').toLowerCase().trim();
  const cityB = (b.city ?? '').toLowerCase().trim();
  const sameCity = !!cityA && cityA === cityB;

  if (similarity >= 0.85 && (sameCity || !cityA || !cityB)) {
    if (a.lat != null && a.lng != null && b.lat != null && b.lng != null) {
      const distance = haversineKm({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng });
      if (distance <= 0.35) return { duplicate: true, reason: 'same_name_within_350m', confidence: 0.9 };
      if (distance > 3) return { duplicate: false, reason: 'same_name_far_apart', confidence: 0 };
    }
    if (sameCity) return { duplicate: true, reason: 'same_name_same_city', confidence: 0.82 };
  }

  return { duplicate: false, reason: 'below_threshold', confidence: similarity };
}
