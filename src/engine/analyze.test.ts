import { describe, it, expect } from 'vitest';
import { analyzeDataset, parseDate, parseDataset, validateUploadedDataset, DEFAULT_ANALYSIS_OPTIONS } from './analyze';
import sample from '../../public/data/filings.json';

const dataset = (filings: unknown[], company = 'Example Analytics Limited') => ({ company, filings });
const accounts = (overrides: Record<string, unknown> = {}) => ({ id: 'A1', form: 'Accounts', filed: '2024-10-20', financial_year: '2023-24', unit: 'rupees', revenue: 1000, profit: 100, ...overrides });

describe('dataset validation and source preservation', () => {
  it('preserves all 19 supplied records and detects an exact duplicate', () => {
    const a = analyzeDataset(sample);
    expect(a.statistics).toMatchObject({ rawRecordCount: 19, duplicateCount: 1, uniqueRecordCount: 18 });
    expect(a.raw.filings).toHaveLength(19);
  });
  it('rejects empty, malformed-root and invalid JSON input safely', () => {
    expect(() => parseDataset(null)).toThrow();
    expect(() => parseDataset({ company: 'X', filings: null })).toThrow();
    expect(() => parseDataset({ company: '', filings: [] })).toThrow();
    expect(() => JSON.parse('{bad json')).toThrow();
    expect(analyzeDataset(dataset([])).financials).toEqual([]);
  });
  it('rejects uploaded datasets when an individual record is missing the required form field', () => {
    const invalid = dataset([{ id: 'X001' }], 'Invalid Test Company');
    expect(() => validateUploadedDataset(invalid)).toThrow(/Record 1: missing required field \"form\"/);
  });
  it('reports record numbers and missing fields for every invalid upload record', () => {
    const invalid = dataset([{ id: 'X001' }, { id: 'X002', form: '' }], 'Invalid Test Company');
    try {
      validateUploadedDataset(invalid);
      throw new Error('Expected upload validation to fail.');
    } catch (error) {
      expect((error as Error).message).toContain('Record 1: missing required field \"form\"');
      expect((error as Error).message).toContain('Record 2: field \"form\"');
    }
  });
  it('accepts a complete valid upload without changing its source records', () => {
    const valid = dataset([accounts()], 'Valid Upload Company');
    expect(validateUploadedDataset(valid)).toEqual(valid);
  });
  it('keeps invalid individual records in raw data but excludes them from analysis', () => {
    const bad = { id: 'BAD', form: '', filed: 'not-a-date' };
    const a = analyzeDataset(dataset([bad, accounts()]));
    expect(a.statistics.invalidRecordCount).toBe(1);
    expect(a.raw.filings[0]).toEqual(bad);
    expect(a.issues.some(x => x.code === 'INVALID_RECORD')).toBe(true);
  });
  it('flags invalid dates without losing the filing', () => {
    const a = analyzeDataset(dataset([accounts({ filed: '31/02/2024' })]));
    expect(a.raw.filings).toHaveLength(1);
    expect(a.timeline).toHaveLength(0);
    expect(a.issues.some(x => x.code === 'INVALID_DATE')).toBe(true);
  });
  it('flags malformed or non-consecutive financial years as invalid records', () => {
    const malformed = analyzeDataset(dataset([accounts({ financial_year: 'FY24' })]));
    const mismatched = analyzeDataset(dataset([accounts({ financial_year: '2023-26' })]));
    expect(malformed.statistics.invalidRecordCount).toBe(1);
    expect(mismatched.statistics.invalidRecordCount).toBe(1);
  });
  it('rejects non-finite numeric fields at record level without losing raw data', () => {
    const bad = accounts({ revenue: Number.POSITIVE_INFINITY });
    const a = analyzeDataset(dataset([bad]));
    expect(a.statistics.invalidRecordCount).toBe(1);
    expect(a.raw.filings[0]).toEqual(bad);
  });
  it('detects conflicting duplicate IDs and preserves both records', () => {
    const a = analyzeDataset(dataset([accounts(), accounts({ revenue: 1200 })]));
    expect(a.issues.some(x => x.code === 'CONFLICTING_FILING_ID')).toBe(true);
    expect(a.raw.filings).toHaveLength(2);
  });
  it('detects identical duplicate IDs without double counting', () => {
    const f = accounts();
    const a = analyzeDataset(dataset([f, { ...f }]));
    expect(a.statistics.duplicateCount).toBe(1);
    expect(a.statistics.uniqueRecordCount).toBe(1);
  });
  it('selects revised accounts and retains both filings', () => {
    const a = analyzeDataset(sample);
    const fy = a.financials.find(x => x.financialYear === '2021-22')!;
    expect(fy.revenueINR).toBe(41_290_000);
    expect(fy.profitINR).toBe(2_980_000);
    expect(fy.sources[0].filingId).toBe('S1171');
    expect(a.raw.filings.filter(x => x.financial_year === '2021-22')).toHaveLength(2);
    expect(a.issues.some(x => x.code === 'REVISED_ACCOUNTS')).toBe(true);
  });
  it('keeps missing financial years null and never calculates growth across a gap', () => {
    const a = analyzeDataset(sample);
    const gap = a.financials.find(x => x.financialYear === '2020-21')!;
    const after = a.financials.find(x => x.financialYear === '2021-22')!;
    expect(gap.status).toBe('missing');
    expect(gap.revenueINR).toBeNull();
    expect(after.revenueGrowth).toBeNull();
  });
});

describe('financial safety and anomaly rules', () => {
  it('supports zero revenue without Infinity or NaN', () => {
    const a = analyzeDataset(dataset([accounts({ revenue: 0, profit: 10 })]));
    const fy = a.financials[0];
    expect(fy.revenueINR).toBe(0);
    expect(fy.profitMargin).toBeNull();
    expect(fy.revenueGrowth).toBeNull();
    expect(a.issues.some(x => x.code === 'ZERO_REVENUE')).toBe(true);
  });
  it('preserves negative profit and calculates a negative margin for positive revenue', () => {
    const a = analyzeDataset(dataset([accounts({ revenue: 1000, profit: -250 })]));
    expect(a.financials[0].profitINR).toBe(-250);
    expect(a.financials[0].profitMargin).toBe(-25);
  });
  it('does not calculate financial values for unsupported units', () => {
    const a = analyzeDataset(dataset([accounts({ unit: 'dollars' })]));
    expect(a.financials[0].revenueINR).toBeNull();
    expect(a.financials[0].status).toBe('partial');
    expect(a.issues.some(x => x.code === 'UNSUPPORTED_UNIT')).toBe(true);
  });
  it('flags missing financial fields as partial', () => {
    const a = analyzeDataset(dataset([accounts({ profit: undefined })]));
    expect(a.financials[0].status).toBe('partial');
    expect(a.issues.some(x => x.code === 'MISSING_FINANCIAL_FIELD')).toBe(true);
  });
  it('preserves unusually large values and flags them against the configured cap', () => {
    const a = analyzeDataset(dataset([accounts({ revenue: 2e15 })]));
    expect(a.financials[0].revenueINR).toBe(2e15);
    expect(a.financials[0].suspicious).toBe(true);
    expect(a.issues.some(x => x.code === 'UNUSUALLY_LARGE_VALUE')).toBe(true);
  });
  it('flags suspicious reported values without modifying them', () => {
    const a = analyzeDataset(dataset([
      accounts({ id: 'A1', financial_year: '2022-23', revenue: 1_000_000 }),
      accounts({ id: 'A2', filed: '2025-10-20', financial_year: '2023-24', revenue: 100_000 }),
    ]));
    expect(a.financials[1].revenueINR).toBe(100_000);
    expect(a.financials[1].suspicious).toBe(true);
    expect(a.issues.some(x => x.code === 'SUSPICIOUS_FINANCIAL_VALUE')).toBe(true);
  });
  it('uses configurable anomaly thresholds', () => {
    const data = dataset([
      accounts({ id: 'A1', financial_year: '2022-23', revenue: 1_000_000 }),
      accounts({ id: 'A2', filed: '2025-10-20', financial_year: '2023-24', revenue: 400_000 }),
    ]);
    expect(analyzeDataset(data).issues.some(x => x.code === 'SUSPICIOUS_FINANCIAL_VALUE')).toBe(false);
    const configured = analyzeDataset(data, { revenueDeclineRatio: 0.5 });
    expect(configured.issues.some(x => x.code === 'SUSPICIOUS_FINANCIAL_VALUE')).toBe(true);
    expect(() => analyzeDataset(data, { revenueDeclineRatio: 2 })).toThrow();
    expect(DEFAULT_ANALYSIS_OPTIONS.revenueDeclineRatio).toBe(0.25);
  });
  it('flags loan chronology by matching lender, not hard-coded filing IDs', () => {
    const a = analyzeDataset(dataset([
      { id: 'L1', form: 'Loan repaid', filed: '2022-01-01', lender: 'Example Bank' },
      { id: 'L2', form: 'Loan registered', filed: '2023-01-01', lender: 'Example Bank' },
    ]));
    expect(a.issues.some(x => x.code === 'LOAN_CHRONOLOGY')).toBe(true);
  });
  it('does not calculate growth from a suspicious prior-year value', () => {
    const a = analyzeDataset(dataset([
      accounts({ id: 'A1', financial_year: '2022-23', revenue: 1_000_000 }),
      accounts({ id: 'A2', filed: '2025-10-20', financial_year: '2023-24', revenue: 100_000 }),
      accounts({ id: 'A3', filed: '2026-10-20', financial_year: '2024-25', revenue: 150_000 }),
    ]));
    expect(a.financials[1].suspicious).toBe(true);
    expect(a.financials[2].revenueGrowth).toBeNull();
  });
  it('does not calculate growth when prior-year revenue is zero', () => {
    const a = analyzeDataset(dataset([
      accounts({ id: 'A1', financial_year: '2022-23', revenue: 0 }),
      accounts({ id: 'A2', filed: '2025-10-20', financial_year: '2023-24', revenue: 100 }),
    ]));
    expect(a.financials[1].revenueGrowth).toBeNull();
  });
});

describe('company independence and date parsing', () => {
  it('reflects each uploaded company rather than sample-company assumptions', () => {
    const a = analyzeDataset(dataset([accounts()], 'Northstar Systems Ltd'));
    expect(a.company).toBe('Northstar Systems Ltd');
    expect(a.timeline).toHaveLength(1);
    expect(a.issues.some(x => /Tarangini|2023-24 figure|2020-21/.test(x.description))).toBe(false);
  });
  it('recognizes supported date formats and rejects impossible dates', () => {
    expect(parseDate('29/10/2019')).toBe('2019-10-29');
    expect(parseDate('2019-10-29')).toBe('2019-10-29');
    expect(parseDate('31/02/2020')).toBeNull();
    expect(parseDate('not-a-date')).toBeNull();
  });
});
