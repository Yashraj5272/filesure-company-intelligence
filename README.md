# FileSure · Company Intelligence

Responsive client-side company filing dashboard built with React, TypeScript, Vite, Recharts and Zod.

## Run locally

```bash
npm install
npm run dev
```

## Verify and build

```bash
npm test
npm run build
```

## Dataset integrity

`public/data/filings.json` is the supplied original 19-record dataset and must remain byte-for-byte unchanged. The analysis engine retains raw records and derives separate normalized and analytical views. It does not write changes back to source data. Uploading another JSON dataset replaces the dashboard only after its root structure has been accepted; invalid uploads leave the previous dashboard visible. The sample can be restored at any time.

Financial amounts are normalized to INR only for the supported units `rupees`, `lakhs`, and `crores`. Missing or unsupported units are not guessed. Missing financial years remain gaps, not zeroes. Duplicate records are excluded from analytical totals but retained in the source data; conflicting IDs are flagged and retained. Explicitly revised accounts are selected while earlier filings remain in source history. Suspicious values are preserved and explained, never corrected automatically.

## Configurable analysis

The revenue-decline warning threshold can be adjusted in the dashboard. The engine also accepts options through `analyzeDataset(input, options)`:

- `revenueDeclineRatio`: fraction of prior-year revenue at or below which a value is flagged (default `0.25`).
- `maxFinancialValueINR`: absolute normalized INR amount above which a value is flagged (default `1e15`).

## Notes and limitations

- The app is static and requires no backend, database, login or AI API.
- Uploaded files are processed in the browser and are not sent to a server by this app.
- Upload limit is 20 MB; performance should be benchmarked with representative large datasets.
- Financial interpretation depends on the quality and consistency of source filings. This tool flags patterns for review and is not an audit or assurance service.
