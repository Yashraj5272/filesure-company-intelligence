export type RawFiling = Record<string, unknown> & { id?: unknown; form?: unknown; filed?: unknown; financial_year?: unknown };
export type RawDataset = { note?: unknown; company: string; filings: RawFiling[] };
export type SourceReference = { filingId: string | null; recordIndex: number };
export type Issue = { id:string; code:string; severity:'info'|'warning'|'error'; title:string; description:string; handling:string; sources:SourceReference[]; financialYear?:string; resolution:'resolved'|'unresolved'|'informational' };
export type AnnualFinancial = { financialYear:string; yearStart:number; revenueINR:number|null; profitINR:number|null; profitMargin:number|null; revenueGrowth:number|null; status:'available'|'missing'|'partial'; sources:SourceReference[]; suspicious:boolean };
export type TimelineEvent = { date:string; title:string; detail:string; source:SourceReference; kind:string };
export type Analysis = { company:string; disclaimer:string; financials:AnnualFinancial[]; timeline:TimelineEvent[]; issues:Issue[]; raw:RawDataset; statistics:{rawRecordCount:number;uniqueRecordCount:number;invalidRecordCount:number;duplicateCount:number;selectedAccountsCount:number}; };
