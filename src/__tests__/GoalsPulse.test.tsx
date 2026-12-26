import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import GoalsPulse from '@/components/dashboard/GoalsPulse';

const fetchResearchGoals = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ session: { user: { id: 'owner' }, access_token: 'test-session' } }),
}));
vi.mock('@/services/apiService', () => ({ ApiService: { fetchResearchGoals } }));

const goals = [
  { id: '1', title: 'Read sources', status: 'active' },
  { id: '2', title: 'Compare findings', status: 'paused' },
  { id: '3', title: 'Draft outline', status: 'completed' },
];

function renderPulse() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return render(<GoalsPulse notebooks={[{ id: 'a', title: 'Alpha' }]} />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    ),
  });
}

afterEach(() => {
  cleanup();
  fetchResearchGoals.mockReset();
});

describe('GoalsPulse', () => {
  it('counts only completed goals toward progress, keeping paused goals in the total', async () => {
    fetchResearchGoals.mockResolvedValue({ goals });
    renderPulse();
    expect(await screen.findByRole('progressbar')).toHaveAttribute('aria-valuenow', '33');
  });

  it('distinguishes a failed request from an empty goal list', async () => {
    fetchResearchGoals.mockRejectedValue(new Error('offline'));
    renderPulse();
    expect(await screen.findByText('Goals unavailable')).toBeInTheDocument();
    expect(screen.queryByText('No goals yet')).not.toBeInTheDocument();
  });

  it('fetches the new notebook when the notebook count stays the same', async () => {
    fetchResearchGoals.mockImplementation(async (id: string) => ({ goals: id === 'a' ? goals : [] }));
    const { rerender } = renderPulse();
    await screen.findByRole('progressbar');
    rerender(<GoalsPulse notebooks={[{ id: 'b', title: 'Beta' }]} />);
    expect(await screen.findByText('No goals yet')).toBeInTheDocument();
    expect(fetchResearchGoals.mock.calls.map(([id]) => id)).toEqual(['a', 'b']);
  });
});
