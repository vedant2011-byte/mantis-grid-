import * as XLSX from 'xlsx';
import { prisma, json } from './db.js';
import { createOrMergeBusiness } from './businesses.js';
import { saveLead } from './crm.js';

const MAX_ROWS = 5000;
const MAX_BYTES = 8 * 1024 * 1024;

/**
 * A rejected import file. Routes translate this into a 4xx so a bad upload is
 * reported as a client error instead of a server fault.
 */
export class ImportError extends Error {
  readonly code = 'IMPORT_INVALID';
}


export const EXPORT_COLUMNS = [
  'Business name',
  'Industry',
  'Category',
  'City',
  'State',
  'Country',
  'Address',
  'Website',
  'Website status',
  'Phone',
  'Email',
  'Rating',
  'Reviews',
  'Lead score',
  'Signals',
  'Stage',
  'Tags',
  'Source',
  'Last verified',
] as const;

export async function buildLeadRows(orgId: string, options: { savedLeadIds?: string[]; searchId?: string }) {
  if (options.searchId) {
    const results = await prisma.searchResult.findMany({
      where: { searchId: options.searchId, search: { orgId } },
      include: {
        business: { include: { signals: true, savedLeads: { where: { orgId }, include: { stage: true } } } },
      },
      orderBy: { score: 'desc' },
    });
    return results.map((r) =>
      rowFromBusiness(r.business, r.score, r.business.signals.map((s) => s.type), r.business.savedLeads[0]?.stage.name ?? ''),
    );
  }

  const leads = await prisma.savedLead.findMany({
    where: { orgId, ...(options.savedLeadIds?.length ? { id: { in: options.savedLeadIds } } : {}) },
    include: { business: { include: { signals: true } }, stage: true },
    orderBy: { createdAt: 'desc' },
  });
  return leads.map((l) =>
    rowFromBusiness(l.business, l.score, l.business.signals.map((s) => s.type), l.stage.name, JSON.parse(l.tags || '[]')),
  );
}

function rowFromBusiness(
  business: {
    name: string;
    industry: string | null;
    category: string | null;
    city: string | null;
    state: string | null;
    country: string | null;
    address: string | null;
    website: string | null;
    websiteStatus: string;
    phone: string | null;
    email: string | null;
    rating: number | null;
    reviewCount: number;
    source: string;
    lastVerifiedAt: Date | null;
  },
  score: number | null,
  signals: string[],
  stage: string,
  tags: string[] = [],
) {
  return {
    'Business name': business.name,
    Industry: business.industry ?? '',
    Category: business.category ?? '',
    City: business.city ?? '',
    State: business.state ?? '',
    Country: business.country ?? '',
    Address: business.address ?? '',
    Website: business.website ?? '',
    'Website status': business.websiteStatus,
    Phone: business.phone ?? '',
    Email: business.email ?? '',
    Rating: business.rating ?? '',
    Reviews: business.reviewCount,
    'Lead score': score ?? '',
    Signals: signals.join('; '),
    Stage: stage,
    Tags: tags.join('; '),
    Source: business.source,
    'Last verified': business.lastVerifiedAt ? business.lastVerifiedAt.toISOString().slice(0, 10) : '',
  };
}

/** Neutralise spreadsheet formula injection without changing readable values. */
function safeCell(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

export function serialiseRows(rows: Record<string, unknown>[], format: 'csv' | 'xlsx'): { buffer: Buffer; mime: string; extension: string } {
  const guarded = rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, safeCell(value)])));
  const worksheet = XLSX.utils.json_to_sheet(guarded, { header: [...EXPORT_COLUMNS] });
  if (format === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(worksheet);
    return { buffer: Buffer.from(csv, 'utf8'), mime: 'text/csv; charset=utf-8', extension: 'csv' };
  }
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Leads');
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  return {
    buffer,
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    extension: 'xlsx',
  };
}

const FIELD_ALIASES: Record<string, string[]> = {
  name: ['business name', 'name', 'company', 'company name', 'business', 'organization'],
  city: ['city', 'town', 'locality'],
  state: ['state', 'region', 'province'],
  country: ['country'],
  address: ['address', 'street', 'full address'],
  website: ['website', 'url', 'site', 'web'],
  phone: ['phone', 'phone number', 'mobile', 'telephone', 'contact number'],
  email: ['email', 'email address', 'e-mail'],
  industry: ['industry', 'category', 'sector', 'niche', 'type'],
  notes: ['notes', 'note', 'comment'],
};

function normalizeHeader(header: string) {
  return header.toLowerCase().trim().replace(/[_-]+/g, ' ');
}

export async function importLeads(input: {
  orgId: string;
  userId: string;
  filename: string;
  base64: string;
}): Promise<{ importJobId: string; imported: number; skipped: number; errors: string[] }> {
  const size = Buffer.byteLength(input.base64, 'base64');
  if (size > MAX_BYTES) throw new ImportError('File is larger than the 8MB limit');
  const extension = input.filename.split('.').pop()?.toLowerCase();
  if (!extension || !['csv', 'xlsx', 'xls'].includes(extension)) {
    throw new ImportError('Only .csv, .xlsx and .xls files are accepted');
  }

  const workbook = XLSX.read(input.base64, { type: 'base64' });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new ImportError('The workbook has no sheets');
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[sheetName], { defval: '' });
  if (rows.length === 0) throw new ImportError('No data rows found');
  if (rows.length > MAX_ROWS) throw new ImportError(`Row limit is ${MAX_ROWS}; split the file`);

  const job = await prisma.importJob.create({
    data: { orgId: input.orgId, userId: input.userId, filename: input.filename.slice(0, 200), totalRows: rows.length, status: 'RUNNING' },
  });

  const headers = Object.keys(rows[0]);
  const mapping: Record<string, string> = {};
  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    const header = headers.find((h) => aliases.includes(normalizeHeader(h)));
    if (header) mapping[field] = header;
  }

  const errors: string[] = [];
  if (!mapping.name) {
    await prisma.importJob.update({
      where: { id: job.id },
      data: { status: 'FAILED', errors: json([{ row: 0, message: 'No business name column detected' }]), completedAt: new Date() },
    });
    throw new ImportError(`Could not find a business name column. Detected headers: ${headers.join(', ')}`);
  }

  let imported = 0;
  let skipped = 0;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const value = (field: string) => {
      const header = mapping[field];
      const raw = header ? row[header] : '';
      return typeof raw === 'string' ? raw.trim() : raw === null || raw === undefined ? '' : String(raw).trim();
    };
    const name = value('name');
    if (!name) {
      skipped += 1;
      errors.push(`Row ${index + 2}: missing business name`);
      continue;
    }
    try {
      const { business } = await createOrMergeBusiness(
        {
          provider: 'csv_import',
          providerId: `${input.orgId}:${name.toLowerCase()}:${value('phone') || value('website') || index}`,
          name,
          industry: value('industry') || null,
          city: value('city') || null,
          state: value('state') || null,
          country: value('country') || null,
          address: value('address') || null,
          website: value('website') || null,
          phone: value('phone') || null,
          email: value('email') || null,
          raw: { row, importedBy: input.userId },
        },
        0.75,
      );
      await saveLead({ orgId: input.orgId, userId: input.userId, businessId: business.id });
      imported += 1;
    } catch (error) {
      skipped += 1;
      errors.push(`Row ${index + 2}: ${error instanceof Error ? error.message : 'import failed'}`);
    }
  }

  await prisma.importJob.update({
    where: { id: job.id },
    data: {
      status: 'COMPLETED',
      imported,
      skipped,
      errors: json(errors.slice(0, 100)),
      completedAt: new Date(),
    },
  });
  return { importJobId: job.id, imported, skipped, errors: errors.slice(0, 20) };
}
