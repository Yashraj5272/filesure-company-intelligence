import { z } from 'zod';
import type { Analysis, AnnualFinancial, Issue, RawDataset, RawFiling, SourceReference, TimelineEvent } from '../types';

export type AnalysisOptions = {
  /** Flag a revenue decline when current revenue is this fraction or less of prior-year revenue. */
  revenueDeclineRatio: number;
  /** Flag normalized financial amounts above this INR absolute value. */
  maxFinancialValueINR: number;
};
export const DEFAULT_ANALYSIS_OPTIONS: Readonly<AnalysisOptions> = Object.freeze({
  revenueDeclineRatio: 0.25,
  maxFinancialValueINR: 1e15,
});

const rootSchema = z.object({
  company: z.string().trim().min(1, 'Company name must not be empty.'),
  filings: z.array(z.unknown()),
}).passthrough();
const filingSchema = z.object({
  id: z.string().trim().min(1).optional(),
  form: z.string({ required_error: 'Required field \"form\" is missing.' }).trim().min(1, 'Field \"form\" must not be empty.'),
  filed: z.unknown().optional(),
  financial_year: z.string().regex(/^\d{4}-\d{2}$/).refine(value => value.slice(5) === String((Number(value.slice(0, 4)) + 1) % 100).padStart(2, '0'), 'Financial year must span consecutive years.').nullable().optional(),
  unit: z.string().trim().min(1).optional(),
  revenue: z.number().finite().optional(),
  profit: z.number().finite().optional(),
  amount_inr: z.number().finite().optional(),
  raised_inr: z.number().finite().optional(),
}).passthrough();
const unitMultiplier: Record<string, number> = { rupees: 1, lakhs: 100_000, crores: 10_000_000 };

export function parseDataset(input: unknown): RawDataset {
  const parsed = rootSchema.safeParse(input);
  if (!parsed.success) throw new Error(`Unsupported JSON structure. Expected an object with a non-empty company name and a filings array. ${parsed.error.issues[0]?.message ?? ''}`.trim());
  return { ...(parsed.data as Record<string, unknown>), company: parsed.data.company, filings: parsed.data.filings as RawFiling[] } as RawDataset;
}

/**
 * Strict validation boundary for user uploads. The analysis engine intentionally
 * retains invalid source rows for audit, but an uploaded dataset must be fully
 * valid before the UI is allowed to replace the currently loaded dashboard.
 */
export function validateUploadedDataset(input: unknown): RawDataset {
  const raw = parseDataset(input);
  const errors: string[] = [];

  raw.filings.forEach((candidate, index) => {
    const parsed = filingSchema.safeParse(candidate);
    if (parsed.success) return;

    for (const problem of parsed.error.issues) {
      const field = problem.path.length ? problem.path.join('.') : 'record';
      const isMissing = problem.code === 'invalid_type' && problem.received === 'undefined';
      errors.push(isMissing
        ? `Record ${index + 1}: missing required field \"${field}\".`
        : `Record ${index + 1}: field \"${field}\" ${problem.message}`);
    }
  });

  if (errors.length) {
    throw new Error(`Upload rejected. Please correct the following filing record errors: ${errors.join(' ')}`);
  }
  return raw;
}

export function parseDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let year: string, month: string, day: string;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const local = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (iso) [, year, month, day] = iso;
  else if (local) [, day, month, year] = local;
  else return null;
  const normalized = `${year}-${month}-${day}`;
  const date = new Date(`${normalized}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === normalized ? normalized : null;
}
const ref = (f: RawFiling, i: number): SourceReference => ({ filingId: typeof f?.id === 'string' ? f.id : null, recordIndex: i });
const sameRecord = (a: RawFiling, b: RawFiling) => {
  const normalize = (f: RawFiling) => ({ ...f, filed: parseDate(f.filed) ?? f.filed });
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
};
const fyStart = (fy: string) => Number(fy.slice(0, 4));
const money = (n: unknown, unit: unknown): number | null => {
  if (typeof n !== 'number' || !Number.isFinite(n) || typeof unit !== 'string') return null;
  const multiplier = unitMultiplier[unit.trim().toLowerCase()];
  if (multiplier === undefined) return null;
  const result = n * multiplier;
  return Number.isFinite(result) ? result : null;
};
const issue = (value: Issue) => value;

export function analyzeDataset(input: unknown, options: Partial<AnalysisOptions> = {}): Analysis {
  const settings: AnalysisOptions = { ...DEFAULT_ANALYSIS_OPTIONS, ...options };
  if (!Number.isFinite(settings.revenueDeclineRatio) || settings.revenueDeclineRatio < 0 || settings.revenueDeclineRatio > 1) throw new Error('Revenue decline threshold must be between 0 and 1.');
  if (!Number.isFinite(settings.maxFinancialValueINR) || settings.maxFinancialValueINR <= 0) throw new Error('Maximum financial value must be a positive finite INR amount.');
  const raw = parseDataset(input), issues: Issue[] = [], valid: RawFiling[] = [], indexes: number[] = [];
  let invalid = 0, duplicates = 0;
  raw.filings.forEach((candidate, i) => {
    const parsed = filingSchema.safeParse(candidate);
    if (!parsed.success) {
      invalid++;
      const f = candidate && typeof candidate === 'object' ? candidate as RawFiling : {};
      issues.push(issue({ id: `invalid-${i}`, code: 'INVALID_RECORD', severity: 'error', title: 'Invalid filing record', description: `Record ${i + 1} failed record validation: ${parsed.error.issues.map(x => `${x.path.join('.') || 'record'} ${x.message}`).join('; ')}.`, handling: 'The original record remains in the filing explorer and raw dataset, but is excluded from typed analysis.', sources: [ref(f, i)], resolution: 'unresolved' }));
      return;
    }
    const f = candidate as RawFiling;
    valid.push(f); indexes.push(i);
    if (parseDate(f.filed) === null) issues.push(issue({ id: `invalid-date-${i}`, code: 'INVALID_DATE', severity: 'warning', title: 'Unrecognized filing date', description: `Record ${i + 1} has a missing or invalid filing date (${String(f.filed)}).`, handling: 'The original date is preserved; the record is omitted from the dated timeline and cannot determine latest filing order.', sources: [ref(f, i)], resolution: 'unresolved' }));
    if (String(f.form).toLowerCase() === 'accounts') {
      if (!f.financial_year) issues.push(issue({ id: `missing-fy-${i}`, code: 'MISSING_FINANCIAL_YEAR_FIELD', severity: 'warning', title: 'Accounts filing has no financial year', description: `Accounts filing ${String(f.id ?? `record ${i + 1}`)} has no valid financial_year.`, handling: 'The record is retained in the filing explorer but cannot be assigned to an annual financial period.', sources: [ref(f, i)], resolution: 'unresolved' }));
      if (typeof f.unit === 'string' && unitMultiplier[f.unit.trim().toLowerCase()] === undefined) issues.push(issue({ id: `unsupported-unit-${i}`, code: 'UNSUPPORTED_UNIT', severity: 'error', title: 'Unsupported financial unit', description: `Accounts filing ${String(f.id ?? `record ${i + 1}`)} uses unsupported unit “${f.unit}”.`, handling: 'Financial values are not converted or guessed. The original values remain visible in the filing explorer.', sources: [ref(f, i)], financialYear: typeof f.financial_year === 'string' ? f.financial_year : undefined, resolution: 'unresolved' }));
      if (!f.unit) issues.push(issue({ id: `missing-unit-${i}`, code: 'MISSING_FINANCIAL_UNIT', severity: 'warning', title: 'Accounts filing has no financial unit', description: `Accounts filing ${String(f.id ?? `record ${i + 1}`)} does not specify a unit for revenue and profit.`, handling: 'No unit is assumed; monetary figures are not normalized until the source unit is known.', sources: [ref(f, i)], financialYear: typeof f.financial_year === 'string' ? f.financial_year : undefined, resolution: 'unresolved' }));
      if (f.revenue === undefined || f.profit === undefined) issues.push(issue({ id: `missing-financial-${i}`, code: 'MISSING_FINANCIAL_FIELD', severity: 'warning', title: 'Accounts filing is incomplete', description: `Accounts filing ${String(f.id ?? `record ${i + 1}`)} is missing ${[f.revenue === undefined ? 'revenue' : '', f.profit === undefined ? 'profit' : ''].filter(Boolean).join(' and ')}.`, handling: 'Available fields are retained; incomplete periods are marked partial and excluded from calculations requiring both values.', sources: [ref(f, i)], financialYear: typeof f.financial_year === 'string' ? f.financial_year : undefined, resolution: 'unresolved' }));
    }
  });

  const unique: RawFiling[] = [], uniqueIndexes: number[] = [];
  valid.forEach((f, j) => {
    const prior = unique.findIndex(x => x.id === f.id && f.id !== undefined && sameRecord(x, f));
    if (prior >= 0) {
      duplicates++;
      issues.push(issue({ id: `duplicate-${String(f.id)}-${j}`, code: 'DUPLICATE_FILING', severity: 'info', title: 'Duplicate filing', description: `Filing ID ${String(f.id)} appears more than once with equivalent content.`, handling: 'One copy is used for analysis; both original records remain available in the raw dataset.', sources: [ref(unique[prior], uniqueIndexes[prior]), ref(f, indexes[j])], resolution: 'resolved' }));
    } else {
      const conflicting = unique.find(x => x.id === f.id && f.id !== undefined);
      if (conflicting) issues.push(issue({ id: `conflict-${String(f.id)}-${j}`, code: 'CONFLICTING_FILING_ID', severity: 'warning', title: 'Conflicting filing ID', description: `Filing ID ${String(f.id)} is reused for records with different content.`, handling: 'Neither record is discarded. Both are retained for review; the records are independently considered for period selection.', sources: [ref(conflicting, uniqueIndexes[unique.indexOf(conflicting)]), ref(f, indexes[j])], resolution: 'unresolved' }));
      unique.push(f); uniqueIndexes.push(indexes[j]);
    }
  });

  const accountEntries = unique.map((f, j) => ({ f, index: uniqueIndexes[j] })).filter(x => String(x.f.form).toLowerCase() === 'accounts' && typeof x.f.financial_year === 'string' && /^\d{4}-\d{2}$/.test(x.f.financial_year));
  const byYear = new Map<string, { f: RawFiling; index: number; isRevised: boolean }>();
  for (const item of accountEntries) {
    const fy = item.f.financial_year as string;
    const revised = String(item.f.note ?? '').toLowerCase().includes('revised');
    const old = byYear.get(fy);
    const itemDate = parseDate(item.f.filed), oldDate = old ? parseDate(old.f.filed) : null;
    if (!old || (revised && !old.isRevised) || (revised === old.isRevised && itemDate !== null && (oldDate === null || itemDate > oldDate))) byYear.set(fy, { ...item, isRevised: revised });
  }
  for (const [fy, selected] of byYear) {
    const all = accountEntries.filter(x => x.f.financial_year === fy);
    if (all.length > 1) issues.push(issue({ id: `revision-${fy}`, code: 'REVISED_ACCOUNTS', severity: 'info', title: 'Multiple accounts filings', description: `${all.map(x => String(x.f.id ?? `record ${x.index + 1}`)).join(', ')} report ${fy}.`, handling: `${selected.isRevised ? 'Explicitly revised' : 'Latest dated'} filing ${String(selected.f.id ?? `record ${selected.index + 1}`)} is selected for analysis; earlier filings remain in source history.`, sources: all.map(x => ref(x.f, x.index)), financialYear: fy, resolution: 'resolved' }));
  }
  const selected = [...byYear.entries()].map(([fy, x]) => ({ fy, ...x })).sort((a, b) => fyStart(a.fy) - fyStart(b.fy));
  const financials: AnnualFinancial[] = [];
  if (selected.length) {
    const first = fyStart(selected[0].fy), last = fyStart(selected[selected.length - 1].fy);
    for (let y = first; y <= last; y++) {
      const fy = `${y}-${String((y + 1) % 100).padStart(2, '0')}`, s = byYear.get(fy);
      if (!s) { financials.push({ financialYear: fy, yearStart: y, revenueINR: null, profitINR: null, profitMargin: null, revenueGrowth: null, status: 'missing', sources: [], suspicious: false }); continue; }
      const validUnit = typeof s.f.unit === 'string' && unitMultiplier[s.f.unit.toLowerCase()] !== undefined;
      const rev = validUnit ? money(s.f.revenue, s.f.unit) : null, profit = validUnit ? money(s.f.profit, s.f.unit) : null;
      const overLimit = [rev, profit].some(v => v !== null && Math.abs(v) > settings.maxFinancialValueINR);
      if (overLimit) issues.push(issue({ id: `large-value-${fy}`, code: 'UNUSUALLY_LARGE_VALUE', severity: 'warning', title: 'Unusually large financial value', description: `One or more normalized values in FY ${fy} exceed the configured limit of ${formatINR(settings.maxFinancialValueINR)}.`, handling: 'The reported values are preserved, but the period is marked suspicious and excluded from growth comparisons until verified.', sources: [ref(s.f, s.index)], financialYear: fy, resolution: 'unresolved' }));
      financials.push({ financialYear: fy, yearStart: y, revenueINR: rev, profitINR: profit, profitMargin: rev !== null && rev > 0 && profit !== null ? safePercent(profit, rev) : null, revenueGrowth: null, status: rev !== null && profit !== null ? 'available' : 'partial', sources: [ref(s.f, s.index)], suspicious: overLimit });
      if (rev === 0) issues.push(issue({ id: `zero-revenue-${fy}`, code: 'ZERO_REVENUE', severity: 'warning', title: 'Zero reported revenue', description: `FY ${fy} reports zero revenue.`, handling: 'Zero is preserved as reported; profit margin and revenue growth are not calculated where the denominator is zero.', sources: [ref(s.f, s.index)], financialYear: fy, resolution: 'unresolved' }));
    }
  }
  const missing = financials.filter(x => x.status === 'missing');
  if (missing.length) issues.push(issue({ id: 'missing-years', code: 'MISSING_FINANCIAL_YEAR', severity: 'warning', title: 'Financial years unavailable', description: `No accounts filing was found for ${missing.map(x => x.financialYear).join(', ')}.`, handling: 'Shown as missing values, not zero; charts retain a gap and year-on-year growth is not calculated across the gap.', sources: [], resolution: 'unresolved' }));

  for (let i = 1; i < financials.length; i++) {
    const cur = financials[i], prev = financials[i - 1];
    if (cur.revenueINR !== null && prev.revenueINR !== null && prev.revenueINR > 0 && cur.revenueINR <= prev.revenueINR * settings.revenueDeclineRatio) {
      cur.suspicious = true;
      issues.push(issue({ id: `suspicious-financial-${cur.financialYear}`, code: 'SUSPICIOUS_FINANCIAL_VALUE', severity: 'warning', title: 'Unusually low reported revenue', description: `Revenue in FY ${cur.financialYear} is at or below ${(settings.revenueDeclineRatio * 100).toFixed(1)}% of the preceding financial year's reported revenue.`, handling: 'The filed value is retained without correction. A unit inconsistency is only a hypothesis; verify the original filing before interpreting the change.', sources: [...prev.sources, ...cur.sources], financialYear: cur.financialYear, resolution: 'unresolved' }));
    }
  }
  for (let i = 0; i < financials.length; i++) {
    const cur = financials[i], prev = financials[i - 1];
    if (cur.status === 'available' && prev?.status === 'available' && cur.yearStart === prev.yearStart + 1 && prev.revenueINR !== null && prev.revenueINR > 0 && cur.revenueINR !== null && !cur.suspicious && !prev.suspicious) cur.revenueGrowth = safePercent(cur.revenueINR - prev.revenueINR, prev.revenueINR);
  }

  const timeline: TimelineEvent[] = [];
  unique.forEach((f, j) => {
    const date = parseDate(f.filed); if (!date) return;
    const form = String(f.form); let title = form, detail = '';
    switch (form.toLowerCase()) {
      case 'incorporation': title = 'Company incorporated'; detail = 'Company incorporation filing.'; break;
      case 'share allotment': title = 'Share capital raised'; detail = `${typeof f.raised_inr === 'number' ? formatINR(f.raised_inr) : 'Capital amount not available'} reported through share allotment.`; break;
      case 'director joined': title = 'Director joined'; detail = `${String(f.name ?? 'Director')} joined.`; break;
      case 'director left': title = 'Director departed'; detail = `${String(f.name ?? 'Director')} left.`; break;
      case 'loan registered': title = 'Loan registered'; detail = `${String(f.lender ?? 'Lender')} · ${typeof f.amount_inr === 'number' ? formatINR(f.amount_inr) : 'Amount unavailable'}.`; break;
      case 'loan repaid': title = 'Loan repayment filed'; detail = `${String(f.lender ?? 'Lender')} · ${typeof f.amount_inr === 'number' ? formatINR(f.amount_inr) : 'Amount unavailable'}.`; break;
      case 'accounts': title = 'Annual accounts filed'; detail = `Financial year ${String(f.financial_year ?? 'not specified')}.`; break;
      case 'annual return': title = 'Annual return filed'; detail = `${String(f.shareholders ?? '—')} shareholders reported.`; break;
    }
    timeline.push({ date, title, detail, source: ref(f, uniqueIndexes[j]), kind: form });
  });
  timeline.sort((a, b) => a.date.localeCompare(b.date));
  const loans = unique.map((f, j) => ({ f, source: ref(f, uniqueIndexes[j]), date: parseDate(f.filed) })).filter(x => /^loan (registered|repaid)$/i.test(String(x.f.form)) && x.date);
  for (const repayment of loans.filter(x => /^loan repaid$/i.test(String(x.f.form)))) {
    const registration = loans.find(x => /^loan registered$/i.test(String(x.f.form)) && String(x.f.lender ?? '').trim().toLowerCase() === String(repayment.f.lender ?? '').trim().toLowerCase() && x.date! > repayment.date!);
    if (registration) issues.push(issue({ id: `loan-chronology-${repayment.source.recordIndex}`, code: 'LOAN_CHRONOLOGY', severity: 'warning', title: 'Loan filing chronology needs verification', description: `A repayment filing (${repayment.date}) for ${String(repayment.f.lender ?? 'the same lender')} predates a registration filing (${registration.date}).`, handling: 'Both records are preserved. The dataset does not establish whether they refer to the same facility or which date, if any, is incorrect.', sources: [repayment.source, registration.source], resolution: 'unresolved' }));
  }
  return { company: raw.company, disclaimer: typeof raw.note === 'string' ? raw.note : '', financials, timeline, issues, raw, statistics: { rawRecordCount: raw.filings.length, uniqueRecordCount: unique.length, invalidRecordCount: invalid, duplicateCount: duplicates, selectedAccountsCount: selected.length } };
}
function safePercent(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return null;
  const result = numerator / denominator * 100;
  return Number.isFinite(result) ? result : null;
}
export function formatINR(value: number): string {
  if (!Number.isFinite(value)) return 'Not available';
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(value);
}
