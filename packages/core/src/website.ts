import { fetchWithTimeout, normalizeWebsite } from './providers.js';

export type WebsiteIssue = { code: string; severity: 'high' | 'medium' | 'low'; detail: string };
export type WebsiteEvidence = { check: string; observation: string; source: string };

export type WebsiteAnalysisResult = {
  url: string;
  finalUrl: string | null;
  reachable: boolean;
  https: boolean;
  httpStatus: number | null;
  responseMs: number | null;
  title: string | null;
  metaDescription: string | null;
  mobileFriendly: boolean | null;
  technologies: string[];
  seo: Record<string, string | number | boolean | null>;
  issues: WebsiteIssue[];
  evidence: WebsiteEvidence[];
  qualityScore: number;
  robotsAllowed: boolean;
  emails: string[];
  phones: string[];
  bookingLinks: string[];
  orderingLinks: string[];
  socialLinks: string[];
  error: string | null;
};

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

function parseRobots(content: string): string[] {
  const disallow: string[] = [];
  let applies = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const [rawKey, ...rest] = line.split(':');
    const key = rawKey.trim().toLowerCase();
    const value = rest.join(':').trim();
    if (key === 'user-agent') applies = value === '*';
    else if (key === 'disallow' && applies && value) disallow.push(value);
  }
  return disallow;
}

function isDisallowed(disallow: string[], pathname: string): boolean {
  return disallow.some((rule) => rule === '/' || (rule.endsWith('*') ? pathname.startsWith(rule.slice(0, -1)) : pathname.startsWith(rule)));
}

/**
 * Fetches a business website that a user explicitly asked to analyse, respects
 * robots.txt for that origin, and reports only observations actually present in
 * the served HTML. No inference is stored as fact.
 */
export async function analyseWebsite(inputUrl: string, options: { deep?: boolean } = {}): Promise<WebsiteAnalysisResult> {
  const normalized = normalizeWebsite(inputUrl);
  const base: WebsiteAnalysisResult = {
    url: inputUrl,
    finalUrl: null,
    reachable: false,
    https: false,
    httpStatus: null,
    responseMs: null,
    title: null,
    metaDescription: null,
    mobileFriendly: null,
    technologies: [],
    seo: {},
    issues: [],
    evidence: [],
    qualityScore: 0,
    robotsAllowed: true,
    emails: [],
    phones: [],
    bookingLinks: [],
    orderingLinks: [],
    socialLinks: [],
    error: null,
  };
  if (!normalized) {
    return { ...base, error: 'No valid website URL on record.' };
  }

  const parsed = new URL(normalized);
  const origin = `${parsed.protocol}//${parsed.host}`;

  // robots.txt (short timeout, treated as informational on failure)
  try {
    const robots = await fetchWithTimeout(`${origin}/robots.txt`, {}, 5000);
    if (robots.ok) {
      const disallow = parseRobots((await robots.text()).slice(0, 100_000));
      if (isDisallowed(disallow, parsed.pathname || '/')) {
        return {
          ...base,
          robotsAllowed: false,
          error: 'robots.txt disallows automated access to this path; analysis skipped.',
          evidence: [{ check: 'robots.txt', observation: `Disallow rules cover ${parsed.pathname || '/'}`, source: `${origin}/robots.txt` }],
        };
      }
    }
  } catch {
    // robots unavailable: proceed, this is a single user-requested page fetch
  }

  const started = Date.now();
  let response: Response;
  try {
    response = await fetchWithTimeout(
      normalized,
      { headers: { Accept: 'text/html,application/xhtml+xml' } },
      10000,
    );
  } catch (error) {
    return {
      ...base,
      url: normalized,
      https: parsed.protocol === 'https:',
      responseMs: Date.now() - started,
      error: error instanceof Error ? error.message : 'Fetch failed',
      issues: [{ code: 'UNREACHABLE', severity: 'high', detail: 'The website did not respond to an HTTP request.' }],
      evidence: [{ check: 'http_fetch', observation: 'No response received', source: normalized }],
    };
  }

  const responseMs = Date.now() - started;
  const finalUrl = response.url || normalized;
  const finalParsed = safeUrl(finalUrl);
  const html = (await response.text()).slice(0, 600_000);
  const lower = html.toLowerCase();

  const titleMatch = html.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i);
  const title = titleMatch?.[1]?.replace(/\s+/g, ' ').trim() ?? null;
  const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']{0,500})/i);
  const metaDescription = descMatch?.[1]?.trim() ?? null;
  const mobileFriendly = /<meta[^>]+name=["']viewport["']/i.test(html);

  const technologies: string[] = [];
  if (/wp-content|wp-includes/i.test(lower)) technologies.push('WordPress');
  if (/cdn\.shopify\.com|shopify/i.test(lower)) technologies.push('Shopify');
  if (/wix\.com|wixstatic/i.test(lower)) technologies.push('Wix');
  if (/squarespace/i.test(lower)) technologies.push('Squarespace');
  if (/webflow/i.test(lower)) technologies.push('Webflow');
  if (/_next\/static|__next_data__/i.test(lower)) technologies.push('Next.js');
  if (/react(-dom)?(\.production)?\.min\.js|data-reactroot/i.test(lower)) technologies.push('React');
  if (/jquery/i.test(lower)) technologies.push('jQuery');
  if (/bootstrap/i.test(lower)) technologies.push('Bootstrap');
  if (/elementor/i.test(lower)) technologies.push('Elementor');
  if (/<font\s|<center>|<marquee/i.test(lower)) technologies.push('Legacy HTML');

  const hasAnalytics = /googletagmanager\.com|google-analytics\.com|gtag\(|plausible\.io|matomo|clarity\.ms|hotjar/i.test(lower);
  const hasPixel = /connect\.facebook\.net|fbq\(|snap\.licdn|linkedin\.com\/px|tiktok\.com\/i18n\/pixel/i.test(lower);
  const bookingLinks = uniqueLinks(html, /(calendly\.com|book(?:ing)?|reserve|appointment|schedule|opentable|resy)/i);
  const orderingLinks = uniqueLinks(html, /(swiggy\.com|zomato\.com|doordash|ubereats|order[-_ ]?online|add to cart|checkout)/i);
  const socialLinks = uniqueLinks(html, /(facebook\.com|instagram\.com|linkedin\.com|twitter\.com|x\.com|youtube\.com)/i);
  const emails = [...new Set((html.match(EMAIL_RE) ?? []).filter((e) => !/\.(png|jpg|jpeg|gif|svg|webp)$/i.test(e)).slice(0, 6))].map((e) => e.toLowerCase());
  const phones = [...new Set((html.match(/href=["']tel:([^"']+)/gi) ?? []).map((h) => decodeURIComponent(h.replace(/href=["']tel:/i, '').replace(/["']$/, ''))).slice(0, 5))];

  const issues: WebsiteIssue[] = [];
  const evidence: WebsiteEvidence[] = [
    { check: 'http_status', observation: `HTTP ${response.status} in ${responseMs}ms`, source: finalUrl },
    { check: 'https', observation: finalParsed?.protocol === 'https:' ? 'HTTPS served' : 'Served over plain HTTP', source: finalUrl },
    { check: 'viewport_meta', observation: mobileFriendly ? 'Viewport meta tag present' : 'No viewport meta tag found', source: finalUrl },
  ];
  if (finalParsed?.protocol !== 'https:') issues.push({ code: 'NO_HTTPS', severity: 'high', detail: 'Site is served over HTTP without TLS.' });
  if (!mobileFriendly) issues.push({ code: 'NOT_MOBILE_FRIENDLY', severity: 'high', detail: 'No responsive viewport meta tag in the served HTML.' });
  if (responseMs > 2500) issues.push({ code: 'SLOW_RESPONSE', severity: 'medium', detail: `Initial HTML took ${responseMs}ms.` });
  if (!title) issues.push({ code: 'MISSING_TITLE', severity: 'medium', detail: 'No <title> element found.' });
  if (!metaDescription) issues.push({ code: 'MISSING_META_DESCRIPTION', severity: 'low', detail: 'No meta description found.' });
  if (!hasAnalytics) issues.push({ code: 'NO_ANALYTICS', severity: 'medium', detail: 'No analytics or tag manager script detected in the HTML.' });
  if (!hasPixel) issues.push({ code: 'NO_TRACKING_PIXEL', severity: 'low', detail: 'No advertising conversion pixel detected.' });
  if (bookingLinks.length === 0) issues.push({ code: 'NO_BOOKING_FLOW', severity: 'medium', detail: 'No booking, reservation or appointment link detected.' });
  if (orderingLinks.length === 0) issues.push({ code: 'NO_ONLINE_ORDERING', severity: 'low', detail: 'No online ordering or checkout link detected.' });
  if (emails.length === 0 && phones.length === 0) issues.push({ code: 'NO_CONTACT_DETAILS', severity: 'medium', detail: 'No mailto or tel link found on the page.' });
  if (html.length > 2_000_000) issues.push({ code: 'LARGE_PAGE', severity: 'low', detail: `HTML payload is ${(html.length / 1024).toFixed(0)}KB.` });
  if (technologies.includes('Legacy HTML')) issues.push({ code: 'OUTDATED_MARKUP', severity: 'medium', detail: 'Deprecated HTML tags (<font>, <center>, <marquee>) found.' });

  if (options.deep) {
    const internalLinks = uniqueLinks(html, /href=/i, 3, finalUrl);
    let broken = 0;
    for (const link of internalLinks) {
      try {
        const head = await fetchWithTimeout(link, { method: 'HEAD' }, 5000);
        if (head.status >= 400) broken += 1;
      } catch {
        broken += 1;
      }
    }
    if (broken > 0) {
      issues.push({ code: 'BROKEN_LINKS', severity: 'medium', detail: `${broken} of ${internalLinks.length} sampled internal links failed.` });
      evidence.push({ check: 'broken_links', observation: `${broken}/${internalLinks.length} sampled links failed`, source: finalUrl });
    }
  }

  let score = 100;
  for (const issue of issues) score -= issue.severity === 'high' ? 18 : issue.severity === 'medium' ? 10 : 4;
  if (!response.ok) score = Math.min(score, 20);
  const qualityScore = Math.max(0, Math.min(100, score));

  return {
    ...base,
    url: normalized,
    finalUrl,
    reachable: response.ok,
    https: finalParsed?.protocol === 'https:',
    httpStatus: response.status,
    responseMs,
    title,
    metaDescription,
    mobileFriendly,
    technologies,
    seo: {
      titleLength: title?.length ?? 0,
      descriptionLength: metaDescription?.length ?? 0,
      hasH1: /<h1[\s>]/i.test(html),
      imageCount: (html.match(/<img[\s>]/gi) ?? []).length,
      imagesWithAlt: (html.match(/<img[^>]+alt=["'][^"']+/gi) ?? []).length,
    },
    issues,
    evidence,
    qualityScore,
    emails,
    phones,
    bookingLinks,
    orderingLinks,
    socialLinks,
    error: response.ok ? null : `HTTP ${response.status}`,
  };
}

function safeUrl(value: string) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function uniqueLinks(html: string, pattern: RegExp, limit = 5, baseUrl?: string): string[] {
  const found = new Set<string>();
  const hrefRe = /href=["']([^"']{1,500})["']/gi;
  let match: RegExpExecArray | null;
  while ((match = hrefRe.exec(html)) && found.size < limit) {
    const href = match[1];
    if (!pattern.test(href)) continue;
    try {
      found.add(baseUrl ? new URL(href, baseUrl).toString() : href);
    } catch {
      // ignore malformed links
    }
  }
  return [...found];
}
