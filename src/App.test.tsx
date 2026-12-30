import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  CartesianGrid: () => null,
  Line: () => null,
  LineChart: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ReferenceLine: () => null,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
}));

const previouslyLoaded = {
  company: 'Previously Loaded Company',
  filings: [{
    id: 'V001', form: 'Accounts', filed: '2024-10-20', financial_year: '2023-24',
    unit: 'rupees', revenue: 1000, profit: 100,
  }],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('JSON upload validation', () => {
  it('keeps the previously loaded dashboard when an uploaded filing is missing form', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => previouslyLoaded,
    }));

    const { container } = render(<App />);
    expect(await screen.findByRole('heading', { name: 'Previously Loaded Company' })).toBeInTheDocument();

    const invalidUpload = {
      company: 'Invalid Test Company',
      filings: [{ id: 'X001' }],
    };
    const file = new File([JSON.stringify(invalidUpload)], 'invalid.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => JSON.stringify(invalidUpload) });
    const input = container.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    fireEvent.change(input as HTMLInputElement, { target: { files: [file] } });

    expect(await screen.findByText(/Record 1: missing required field "form"/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Previously Loaded Company' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Invalid Test Company' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Your previous dashboard is still available/)).toBeInTheDocument());
  });
});
