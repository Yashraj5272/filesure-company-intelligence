
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, AlertTriangle, ArrowUpRight, Building2, CalendarDays,
  CheckCircle2, ChevronDown, ChevronUp, CircleHelp, FileJson,
  FileText, Landmark, Moon, Sun, TrendingUp, Upload, Wallet, X
} from 'lucide-react';
import {
  CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer,
  Tooltip, XAxis, YAxis
} from 'recharts';
import {
  analyzeDataset, DEFAULT_ANALYSIS_OPTIONS, formatINR,
  validateUploadedDataset
} from './engine/analyze';
import type { Analysis, AnnualFinancial, Issue } from './types';

const moneyShort = (n: number | null) =>
  n === null
    ? '—'
    : n >= 1e7
      ? `₹${(n / 1e7).toFixed(2)} Cr`
      : n >= 1e5
        ? `₹${(n / 1e5).toFixed(2)} L`
        : `₹${Math.round(n).toLocaleString('en-IN')}`;

const sampleUrl = '/data/filings.json';

function businessSummary(a: Analysis): string {
  const years = a.financials.filter(f => f.status !== 'missing');
  const latest = [...years].reverse()[0];
  const incorporated = a.timeline.find(
    e => e.kind.toLowerCase() === 'incorporation'
  );
  const losses = years.filter(
    f => f.profitINR !== null && f.profitINR < 0
  ).length;
  const profits = years.filter(
    f => f.profitINR !== null && f.profitINR > 0
  ).length;
  const gaps = a.financials
    .filter(f => f.status === 'missing')
    .map(f => f.financialYear);

  const parts = [
    `${a.company} has ${a.statistics.rawRecordCount} source filing records, of which ${a.statistics.uniqueRecordCount} are unique after duplicate review.`
  ];

  if (incorporated) {
    parts.push(
      `The filing timeline includes an incorporation record dated ${incorporated.date}.`
    );
  }

  parts.push(
    `${years.length} financial period${years.length === 1 ? ' is' : 's are'} available for analysis${profits || losses ? `, including ${profits} profitable and ${losses} loss-making period${profits + losses === 1 ? '' : 's'}` : ''}.`
  );

  if (latest) {
    parts.push(
      `The latest available accounts are for FY ${latest.financialYear}; reported revenue is ${latest.revenueINR === null ? 'unavailable' : formatINR(latest.revenueINR)} and reported profit or loss is ${latest.profitINR === null ? 'unavailable' : formatINR(latest.profitINR)}.`
    );
  }

  if (gaps.length) {
    parts.push(
      `No accounts were found for ${gaps.join(', ')}; these gaps are not treated as zero.`
    );
  }

  if (
    a.issues.some(
      x =>
        x.code === 'SUSPICIOUS_FINANCIAL_VALUE' ||
        x.code === 'UNUSUALLY_LARGE_VALUE'
    )
  ) {
    parts.push(
      'One or more financial values require source verification; reported figures have not been adjusted.'
    );
  }

  return parts.join(' ');
}

function Source({ ids }: { ids: string[] }) {
  return (
    <span className="sources">
      {ids.length
        ? `Source ${[...new Set(ids)].join(', ')}`
        : 'No filing source'}
    </span>
  );
}

function Metric({
  label,
  value,
  sub,
  icon,
  positive
}: {
  label: string;
  value: string;
  sub: string;
  icon: React.ReactNode;
  positive?: boolean;
}) {
  return (
    <article className="metric card">
      <div className="metric-top">
        <span>{label}</span>
        <span className="metric-icon">{icon}</span>
      </div>
      <strong>{value}</strong>
      <small
        className={
          positive === undefined
            ? 'muted'
            : positive
              ? 'good'
              : 'bad'
        }
      >
        {sub}
      </small>
    </article>
  );
}

function CustomTooltip({
  active,
  payload,
  label
}: {
  active?: boolean;
  payload?: Array<{ payload: AnnualFinancial; value: number | null }>;
  label?: string;
}) {
  if (!active || !payload?.length) return null;

  const p = payload[0].payload;

  return (
    <div className="chart-tip">
      <b>FY {label}</b>
      <div>{moneyShort(p.revenueINR)}</div>
      <small>
        <Source
          ids={p.sources.map(
            s => s.filingId ?? `record ${s.recordIndex + 1}`
          )}
        />
      </small>
      {p.suspicious && (
        <em>Review: unusually low reported value</em>
      )}
    </div>
  );
}

function IssueCard({
  issue,
  expanded,
  onToggle
}: {
  issue: Issue;
  expanded: boolean;
  onToggle: () => void;
}) {
  const status =
    issue.resolution === 'resolved'
      ? 'Resolved'
      : issue.resolution === 'informational'
        ? 'Informational'
        : 'Needs review';

  return (
    <article className={`issue ${issue.resolution}`}>
      <button
        className="issue-head"
        onClick={onToggle}
        aria-expanded={expanded}
      >
        <span className="issue-symbol">
          {issue.resolution === 'resolved' ? (
            <CheckCircle2 size={18} />
          ) : (
            <AlertTriangle size={18} />
          )}
        </span>
        <span className="issue-title">
          <b>{issue.title}</b>
          <small>{issue.financialYear ?? issue.description}</small>
        </span>
        <span className="status">{status}</span>
        {expanded ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
      </button>

      {expanded && (
        <div className="issue-body">
          <p>{issue.description}</p>
          <p>
            <b>Handling:</b> {issue.handling}
          </p>
          <Source
            ids={issue.sources.map(
              s => s.filingId ?? `record ${s.recordIndex + 1}`
            )}
          />
        </div>
      )}
    </article>
  );
}

export default function App() {
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    (localStorage.getItem('filesure-theme') as 'light' | 'dark') || 'light'
  );
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<string[]>([]);
  const [showFilings, setShowFilings] = useState(false);
  const [filter, setFilter] = useState('All filings');
  const [anomalyThreshold, setAnomalyThreshold] = useState(
    DEFAULT_ANALYSIS_OPTIONS.revenueDeclineRatio * 100
  );

  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('filesure-theme', theme);
  }, [theme]);

  const loadSample = async () => {
    setBusy(true);
    setError('');

    try {
      const r = await fetch(sampleUrl);

      if (!r.ok) {
        throw new Error('Could not load the sample dataset.');
      }

      setAnalysis(
        analyzeDataset(await r.json(), {
          revenueDeclineRatio: anomalyThreshold / 100
        })
      );

      setExpanded([]);
      setShowFilings(false);
      setFilter('All filings');
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : 'Unexpected error while loading the sample.'
      );
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void loadSample();
  }, []);

  const onFile = async (file?: File) => {
    if (!file) return;

    setBusy(true);
    setError('');

    try {
      if (file.size > 20 * 1024 * 1024) {
        throw new Error(
          'This file is larger than the current 20 MB upload limit.'
        );
      }

      const parsed = JSON.parse(await file.text());

      validateUploadedDataset(parsed);

      const result = analyzeDataset(parsed, {
        revenueDeclineRatio: anomalyThreshold / 100
      });

      setAnalysis(result);
      setExpanded([]);
      setShowFilings(false);
      setFilter('All filings');
    } catch (e) {
      setError(
        e instanceof SyntaxError
          ? 'This file is not valid JSON. Check the file and try again.'
          : e instanceof Error
            ? e.message
            : 'The file could not be analysed.'
      );
    } finally {
      setBusy(false);

      if (inputRef.current) {
        inputRef.current.value = '';
      }
    }
  };

  const latest = analysis
    ? [...analysis.financials].reverse().find(f => f.status !== 'missing')
    : undefined;

  const prev = latest
    ? analysis?.financials.find(
        f => f.yearStart === latest.yearStart - 1
      )
    : undefined;

  // Safe local values: TypeScript can narrow these independently.
  const profitMargin = latest?.profitMargin;
  const revenueGrowth = latest?.revenueGrowth;
  const profitINR = latest?.profitINR;

  const revenueData =
    analysis?.financials.map(f => ({
      year: f.financialYear,
      revenue:
        f.revenueINR === null ? null : f.revenueINR / 1e5,
      suspicious: f.suspicious,
      source: f.sources.map(s => s.filingId).join(', ')
    })) ?? [];

  const profitData =
    analysis?.financials.map(f => ({
      year: f.financialYear,
      profit:
        f.profitINR === null ? null : f.profitINR / 1e5,
      suspicious: f.suspicious,
      source: f.sources.map(s => s.filingId).join(', ')
    })) ?? [];

  const filtered = useMemo(
    () =>
      analysis?.raw.filings
        .map((f, i) => ({ f, i }))
        .filter(
          ({ f }) =>
            filter === 'All filings' || String(f.form) === filter
        ) ?? [],
    [analysis, filter]
  );

  const forms = analysis
    ? [
        'All filings',
        ...Array.from(
          new Set(analysis.raw.filings.map(f => String(f.form)))
        )
      ]
    : ['All filings'];

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <Activity size={20} />
          </div>
          <div>
            <b>FileSure</b>
            <small>COMPANY INTELLIGENCE</small>
          </div>
        </div>

        <div className="top-actions">
          <span className="privacy">
            <span /> Client-side analysis
          </span>

          <button
            className="theme-btn"
            onClick={() =>
              setTheme(theme === 'light' ? 'dark' : 'light')
            }
            aria-label={`Switch to ${
              theme === 'light' ? 'dark' : 'light'
            } theme`}
          >
            {theme === 'light' ? (
              <Moon size={17} />
            ) : (
              <Sun size={17} />
            )}
            <span>
              {theme === 'light' ? 'Dark mode' : 'Light mode'}
            </span>
          </button>

          <button
            className="primary-btn"
            onClick={() => inputRef.current?.click()}
          >
            <Upload size={16} /> Upload JSON
          </button>

          <input
            ref={inputRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={e => void onFile(e.target.files?.[0])}
          />
        </div>
      </header>

      <main className="main">
        {error && (
          <div className="alert error-alert">
            <AlertTriangle size={18} />
            <span>
              {error}{' '}
              {analysis
                ? 'Your previous dashboard is still available.'
                : ''}
            </span>
            <button
              onClick={() => setError('')}
              aria-label="Dismiss error"
            >
              <X size={16} />
            </button>
          </div>
        )}

        {busy && (
          <div className="loading">
            <span className="spinner" />
            Processing company filings…
          </div>
        )}

        {analysis && (
          <>
            <section className="company-head">
              <div>
                <div className="eyebrow">
                  <span className="eyebrow-dot" />
                  COMPANY PROFILE <span className="separator">/</span>{' '}
                  FILING ANALYSIS
                </div>

                <h1>
                  {analysis.company.replace(/ Private Limited$/, '')}
                </h1>

                <p>
                  {analysis.company.endsWith('Private Limited')
                    ? 'Private Limited company'
                    : ''}
                  <span> · </span>
                  {analysis.financials.length
                    ? `${analysis.financials[0].financialYear} to ${
                        analysis.financials.at(-1)?.financialYear
                      }`
                    : 'Filing history'}
                  <span> · </span>
                  <span className="fictional">
                    {analysis.disclaimer || 'Uploaded filing dataset'}
                  </span>
                </p>
              </div>

              <div className="company-badge">
                <Building2 size={20} />
                <span>
                  <b>{analysis.statistics.rawRecordCount}</b>
                  <small>Original filings</small>
                </span>
              </div>
            </section>

            <section className="section">
              <div className="section-heading">
                <div>
                  <span className="kicker">FINANCIAL SNAPSHOT</span>
                  <h2>Latest annual performance</h2>
                </div>
                <span className="period-pill">
                  {latest
                    ? `FY ${latest.financialYear}`
                    : 'No annual accounts'}
                </span>
              </div>

              <div className="metric-grid">
                <Metric
                  label="Reported revenue"
                  value={moneyShort(latest?.revenueINR ?? null)}
                  sub="Latest available accounts"
                  icon={<Wallet size={18} />}
                />

                <Metric
                  label="Reported profit / loss"
                  value={moneyShort(profitINR ?? null)}
                  sub={
                    profitINR == null
                      ? 'Not available'
                      : profitINR >= 0
                        ? 'Reported profit'
                        : 'Reported loss'
                  }
                  icon={<TrendingUp size={18} />}
                  positive={
                    profitINR == null ? undefined : profitINR >= 0
                  }
                />

                <Metric
                  label="Profit margin"
                  value={
                    profitMargin == null
                      ? '—'
                      : `${profitMargin.toFixed(2)}%`
                  }
                  sub="Profit ÷ revenue"
                  icon={<Activity size={18} />}
                  positive={
                    profitMargin == null
                      ? undefined
                      : profitMargin >= 0
                  }
                />

                <Metric
                  label="Revenue vs prior year"
                  value={
                    revenueGrowth == null
                      ? 'Review'
                      : `${revenueGrowth >= 0 ? '+' : ''}${revenueGrowth.toFixed(1)}%`
                  }
                  sub={
                    prev?.status === 'missing'
                      ? 'Prior financial year unavailable'
                      : latest?.suspicious
                        ? 'Adjacent-year comparison needs review'
                        : 'Consecutive reported year comparison'
                  }
                  icon={<ArrowUpRight size={18} />}
                  positive={
                    revenueGrowth == null
                      ? undefined
                      : revenueGrowth >= 0
                  }
                />
              </div>
            </section>

            <section className="summary-panel card">
              <div className="summary-icon">
                <CircleHelp size={20} />
              </div>
              <div>
                <span className="kicker">THE BUSINESS STORY</span>
                <h2>A quick read of the company’s filings</h2>
                <p>{businessSummary(analysis)}</p>
                <div className="summary-foot">
                  <span>
                    <CalendarDays size={14} />{' '}
                    {analysis.statistics.selectedAccountsCount} selected
                    annual account periods
                  </span>
                  <span>
                    <FileText size={14} />{' '}
                    {analysis.statistics.uniqueRecordCount} unique filings
                    after duplicate review
                  </span>
                </div>
              </div>
            </section>

            <section className="section">
              <div className="section-heading">
                <div>
                  <span className="kicker">PERFORMANCE TRENDS</span>
                  <h2>Revenue and profitability</h2>
                </div>
                <span className="chart-note">Values shown in ₹ lakh</span>
              </div>

              <div className="chart-grid">
                <article className="card chart-card">
                  <div className="chart-title">
                    <div>
                      <h3>Revenue trend</h3>
                      <p>Annual reported revenue</p>
                    </div>
                    <span className="legend blue">
                      <i /> Revenue
                    </span>
                  </div>

                  <div className="chart-wrap">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart
                        data={revenueData}
                        margin={{
                          top: 14,
                          right: 12,
                          left: 2,
                          bottom: 8
                        }}
                      >
                        <CartesianGrid
                          strokeDasharray="3 3"
                          vertical={false}
                          stroke="var(--grid)"
                        />
                        <XAxis
                          dataKey="year"
                          tick={{
                            fontSize: 11,
                            fill: 'var(--muted)'
                          }}
                          tickLine={false}
                          axisLine={false}
                        />
                        <YAxis
                          tick={{
                            fontSize: 11,
                            fill: 'var(--muted)'
                          }}
                          tickLine={false}
                          axisLine={false}
                          width={42}
                        />
                        <Tooltip
                          content={({ active, payload, label }) =>
                            active && payload?.length ? (
                              <div className="chart-tip">
                                <b>FY {label}</b>
                                <div>
                                  {payload[0].value === null
                                    ? 'Unavailable'
                                    : `₹${Number(
                                        payload[0].value
                                      ).toFixed(2)} L`}
                                </div>
                                <small>
                                  {payload[0].payload.source ||
                                    'No filing source'}
                                </small>
                                {payload[0].payload.suspicious && (
                                  <em>
                                    Suspicious value · verify source
                                  </em>
                                )}
                              </div>
                            ) : null
                          }
                        />
                        <Line
                          type="monotone"
                          dataKey="revenue"
                          stroke="var(--blue)"
                          strokeWidth={2.8}
                          dot={(props: any) =>
                            props.payload?.suspicious ? (
                              <circle
                                cx={props.cx}
                                cy={props.cy}
                                r={5}
                                fill="var(--amber)"
                                stroke="var(--surface)"
                                strokeWidth={2}
                              />
                            ) : (
                              <circle
                                cx={props.cx}
                                cy={props.cy}
                                r={3.5}
                                fill="var(--blue)"
                                stroke="var(--surface)"
                                strokeWidth={2}
                              />
                            )
                          }
                          activeDot={{ r: 6 }}
                          connectNulls={false}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>

                  <p className="chart-caption">
                    <span className="amber-dot" /> Amber point indicates a
                    value requiring review. Gaps represent unavailable data.
                  </p>
                </article>

                <article className="card chart-card">
                  <div className="chart-title">
                    <div>
                      <h3>Profit and loss</h3>
                      <p>Reported annual result</p>
                    </div>
                    <span className="legend green">
                      <i /> Profit / loss
                    </span>
                  </div>

                  <div className="chart-wrap">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart
                        data={profitData}
                        margin={{
                          top: 14,
                          right: 12,
                          left: 2,
                          bottom: 8
                        }}
                      >
                        <CartesianGrid
                          strokeDasharray="3 3"
                          vertical={false}
                          stroke="var(--grid)"
                        />
                        <XAxis
                          dataKey="year"
                          tick={{
                            fontSize: 11,
                            fill: 'var(--muted)'
                          }}
                          tickLine={false}
                          axisLine={false}
                        />
                        <YAxis
                          tick={{
                            fontSize: 11,
                            fill: 'var(--muted)'
                          }}
                          tickLine={false}
                          axisLine={false}
                          width={42}
                        />
                        <ReferenceLine
                          y={0}
                          stroke="var(--muted)"
                          strokeDasharray="4 4"
                        />
                        <Tooltip
                          content={({ active, payload, label }) =>
                            active && payload?.length ? (
                              <div className="chart-tip">
                                <b>FY {label}</b>
                                <div>
                                  {payload[0].value === null
                                    ? 'Unavailable'
                                    : `₹${Number(
                                        payload[0].value
                                      ).toFixed(2)} L`}
                                </div>
                                <small>
                                  {payload[0].payload.source ||
                                    'No filing source'}
                                </small>
                              </div>
                            ) : null
                          }
                        />
                        <Line
                          type="monotone"
                          dataKey="profit"
                          stroke="var(--green)"
                          strokeWidth={2.8}
                          dot={(props: any) => (
                            <circle
                              cx={props.cx}
                              cy={props.cy}
                              r={4}
                              fill={
                                props.payload?.profit < 0
                                  ? 'var(--red)'
                                  : props.payload?.suspicious
                                    ? 'var(--amber)'
                                    : 'var(--green)'
                              }
                              stroke="var(--surface)"
                              strokeWidth={2}
                            />
                          )}
                          connectNulls={false}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>

                  <p className="chart-caption">
                    <span className="green-dot" /> Green = profit{' '}
                    <span className="red-dot" /> Red = loss{' '}
                    <span className="muted-dot" /> Grey = unavailable
                  </p>
                </article>
              </div>
            </section>

            <section className="section lower-grid">
              <div>
                <div className="section-heading">
                  <div>
                    <span className="kicker">FILING HISTORY</span>
                    <h2>Company journey</h2>
                  </div>
                  <span className="count-pill">
                    {analysis.timeline.length} events
                  </span>
                </div>

                <div className="timeline">
                  {analysis.timeline.map((ev, i) => (
                    <article
                      className="timeline-item"
                      key={`${ev.source.recordIndex}-${i}`}
                    >
                      <div className="timeline-rail">
                        <span className="timeline-point" />
                      </div>
                      <div className="timeline-content">
                        <div className="timeline-date">
                          {new Date(
                            `${ev.date}T00:00:00`
                          ).toLocaleDateString('en-IN', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric'
                          })}
                        </div>
                        <b>{ev.title}</b>
                        <p>{ev.detail}</p>
                        <Source
                          ids={[
                            ev.source.filingId ??
                              `record ${ev.source.recordIndex + 1}`
                          ]}
                        />
                      </div>
                    </article>
                  ))}
                </div>
              </div>

              <div>
                <div className="section-heading">
                  <div>
                    <span className="kicker">
                      RELIABILITY & TRANSPARENCY
                    </span>
                    <h2>Data quality report</h2>
                  </div>
                  <span className="count-pill">
                    {analysis.issues.length} findings
                  </span>
                </div>

                <div className="threshold-control">
                  <label htmlFor="anomaly-threshold">
                    Revenue decline warning threshold{' '}
                    <b>{anomalyThreshold}%</b>
                  </label>
                  <input
                    id="anomaly-threshold"
                    type="range"
                    min="5"
                    max="90"
                    step="5"
                    value={anomalyThreshold}
                    onChange={e => {
                      const value = Number(e.target.value);
                      setAnomalyThreshold(value);
                      setAnalysis(current =>
                        current
                          ? analyzeDataset(current.raw, {
                              revenueDeclineRatio: value / 100
                            })
                          : current
                      );
                    }}
                  />
                  <small>
                    Flags a reported year-on-year decline to or below this
                    share of the prior year. Values are never changed.
                  </small>
                </div>

                <div className="issue-list">
                  {analysis.issues.length ? (
                    analysis.issues.map(issue => (
                      <IssueCard
                        key={issue.id}
                        issue={issue}
                        expanded={expanded.includes(issue.id)}
                        onToggle={() =>
                          setExpanded(v =>
                            v.includes(issue.id)
                              ? v.filter(x => x !== issue.id)
                              : [...v, issue.id]
                          )
                        }
                      />
                    ))
                  ) : (
                    <div className="empty">
                      No data quality issues detected in the supported checks.
                    </div>
                  )}
                </div>

                <div className="integrity-note">
                  <Landmark size={17} />
                  <p>
                    <b>Integrity first</b>
                    <br />
                    Original filing values are retained. Suspicious values
                    are flagged, never silently corrected.
                  </p>
                </div>
              </div>
            </section>

            <section className="section filing-section">
              <div className="section-heading">
                <div>
                  <span className="kicker">AUDIT TRAIL</span>
                  <h2>Original filing records</h2>
                  <p className="section-sub">
                    Inspect the source records used to build this dashboard.
                  </p>
                </div>
                <button
                  className="secondary-btn"
                  onClick={() => setShowFilings(!showFilings)}
                >
                  {showFilings ? 'Hide filings' : 'Explore filings'}{' '}
                  {showFilings ? (
                    <ChevronUp size={16} />
                  ) : (
                    <ChevronDown size={16} />
                  )}
                </button>
              </div>

              {showFilings && (
                <div className="filing-table-wrap">
                  <div className="table-toolbar">
                    <span>{filtered.length} records</span>
                    <select
                      value={filter}
                      onChange={e => setFilter(e.target.value)}
                      aria-label="Filter filing type"
                    >
                      {forms.map(f => (
                        <option key={f}>{f}</option>
                      ))}
                    </select>
                  </div>

                  <table>
                    <thead>
                      <tr>
                        <th>Filing ID</th>
                        <th>Filing type</th>
                        <th>Filed date</th>
                        <th>Financial year</th>
                        <th>Original details</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map(({ f, i }) => (
                        <tr key={i}>
                          <td>
                            <b>{String(f.id ?? '—')}</b>
                            <small>Record #{i + 1}</small>
                          </td>
                          <td>{String(f.form ?? 'Unknown')}</td>
                          <td>{String(f.filed ?? '—')}</td>
                          <td>{String(f.financial_year ?? '—')}</td>
                          <td>
                            <code>{JSON.stringify(f)}</code>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="upload-strip card">
              <div className="upload-symbol">
                <FileJson size={22} />
              </div>
              <div>
                <b>Analyse another company</b>
                <p>
                  Upload a JSON filing dataset to generate a fresh dashboard.
                  Your current view is replaced only after successful
                  validation.
                </p>
                <small>
                  JSON format · Up to 20 MB · Processed locally in your browser
                </small>
              </div>
              <div className="upload-buttons">
                <button
                  className="primary-btn"
                  onClick={() => inputRef.current?.click()}
                >
                  <Upload size={16} /> Upload JSON
                </button>
                <button
                  className="text-btn"
                  onClick={() => void loadSample()}
                >
                  Restore sample dataset
                </button>
              </div>
            </section>
          </>
        )}
      </main>

      <footer>
        <span>
          FileSure <span className="footer-dot">·</span> Company Intelligence
        </span>
        <span>
          Deterministic analysis <span className="footer-dot">·</span>{' '}
          Source-traceable results
        </span>
      </footer>
    </div>
  );
}
