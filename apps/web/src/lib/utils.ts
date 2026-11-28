import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatNumber(value: number | null | undefined) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return new Intl.NumberFormat('en-IN').format(value);
}

export function formatCurrency(paise: number | null | undefined) {
  if (paise === null || paise === undefined) return '—';
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(paise / 100);
}

export function formatDate(value: string | Date | null | undefined, withTime = false) {
  if (!value) return '—';
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
}

export function relativeTime(value: string | Date | null | undefined) {
  if (!value) return '—';
  const date = typeof value === 'string' ? new Date(value) : value;
  const diff = Date.now() - date.getTime();
  const minutes = Math.round(diff / 60000);
  if (Math.abs(minutes) < 1) return 'just now';
  if (Math.abs(minutes) < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 30) return `${days}d ago`;
  return formatDate(date);
}

export function scoreTone(score: number | null | undefined) {
  if (score === null || score === undefined) return { label: 'Unscored', className: 'bg-ink-100 text-ink-600 border-ink-200' };
  if (score >= 75) return { label: 'Hot', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
  if (score >= 55) return { label: 'Warm', className: 'bg-amber-50 text-amber-700 border-amber-200' };
  if (score >= 35) return { label: 'Cool', className: 'bg-sky-50 text-sky-700 border-sky-200' };
  return { label: 'Cold', className: 'bg-slate-50 text-slate-600 border-slate-200' };
}

export const SIGNAL_LABELS: Record<string, string> = {
  NO_WEBSITE: 'No website',
  BROKEN_WEBSITE: 'Broken website',
  POOR_WEBSITE: 'Poor website',
  NO_SSL: 'No HTTPS',
  NOT_MOBILE_FRIENDLY: 'Not mobile friendly',
  NO_ANALYTICS: 'No analytics',
  NO_AD_PIXEL: 'No ad pixel',
  NO_ONLINE_BOOKING: 'No online booking',
  NO_ONLINE_ORDERING: 'No online ordering',
  WEAK_SEO: 'Weak SEO',
  WEAK_SOCIAL: 'Weak social',
  RECENTLY_FUNDED: 'Recently funded',
  HIRING: 'Hiring',
  EXPANDING: 'Expanding',
  NEW_BUSINESS: 'New business',
  LOW_REVIEW_VOLUME: 'Low review volume',
};

export function signalLabel(type: string) {
  return SIGNAL_LABELS[type] ?? type.replace(/_/g, ' ').toLowerCase();
}

export function initials(name: string) {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');
}

export function truncate(value: string, length = 90) {
  return value.length > length ? `${value.slice(0, length - 1)}…` : value;
}
