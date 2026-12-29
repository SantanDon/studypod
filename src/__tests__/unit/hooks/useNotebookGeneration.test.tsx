import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useNotebookGeneration } from '@/hooks/useNotebookGeneration';

const state = vi.hoisted(() => ({
  session: null as { access_token: string } | null,
  enabled: false,
  health: vi.fn(),
  completion: vi.fn(),
  updateLocal: vi.fn(),
  updateCloud: vi.fn(),
  toast: vi.fn(),
  source: { id: 'source', title: 'Synthetic lesson', type: 'text', content: 'Synthetic source explains how rainfall replenishes a reservoir and supplies the town.' },
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ session: state.session }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: state.toast }) }));
vi.mock('@/config/ollamaConfig', () => ({ isOllamaEnabled: () => state.enabled }));
vi.mock('@/lib/ai/ollamaService', () => ({ checkOllamaHealth: state.health, chatCompletion: state.completion }));
vi.mock('@/services/localStorageService', () => ({ localStorageService: {
  getSources: () => [state.source], updateNotebook: state.updateLocal,
} }));
vi.mock('@/services/apiService', () => ({ ApiService: {
  fetchSources: async () => [state.source], updateNotebook: state.updateCloud,
} }));

beforeEach(() => {
  vi.clearAllMocks();
  state.session = null;
  state.enabled = false;
  state.health.mockResolvedValue(true);
  state.completion.mockResolvedValue(JSON.stringify({ title: 'Local rainfall lesson' }));
  state.updateLocal.mockReturnValue({ id: 'notebook' });
  state.updateCloud.mockResolvedValue({ id: 'notebook' });
});

async function importSource() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const hook = renderHook(() => useNotebookGeneration(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  try {
    await act(async () => {
      await hook.result.current.generateNotebookContentAsync({ notebookId: 'notebook', sourceType: 'text' });
    });
  } finally {
    hook.unmount();
    client.clear();
  }
}

describe('automatic import enrichment', () => {
  it.each([false, true])('skips AI without local opt-in (signed in: %s)', async (signedIn) => {
    if (signedIn) state.session = { access_token: 'synthetic-session' };
    await importSource();
    expect(state.health).not.toHaveBeenCalled();
    expect(state.completion).not.toHaveBeenCalled();
    const save = signedIn ? state.updateCloud : state.updateLocal;
    expect(save.mock.calls.at(-1)?.[1]).toEqual(expect.objectContaining({
      title: 'Synthetic lesson', description: state.source.content,
      generation_status: 'completed', example_questions: expect.any(Array),
    }));
  });

  it('skips AI when the opted-in local server is unavailable', async () => {
    state.enabled = true;
    state.health.mockResolvedValue(false);
    await importSource();
    expect(state.health).toHaveBeenCalledOnce();
    expect(state.completion).not.toHaveBeenCalled();
    expect(state.updateLocal).toHaveBeenLastCalledWith('notebook', expect.objectContaining({ generation_status: 'completed' }));
  });

  it('pins healthy automatic enrichment to local-only inference', async () => {
    state.enabled = true;
    await importSource();
    expect(state.completion).toHaveBeenCalledOnce();
    expect(state.completion).toHaveBeenCalledWith(expect.objectContaining({ localOnly: true }));
    expect(state.updateLocal).toHaveBeenLastCalledWith('notebook', expect.objectContaining({ title: 'Local rainfall lesson' }));
  });

  it('keeps deterministic metadata if local inference fails without retrying AI', async () => {
    state.enabled = true;
    state.completion.mockRejectedValueOnce(new Error('Synthetic local server stopped'));
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await importSource();
      expect(state.completion).toHaveBeenCalledOnce();
      expect(state.updateLocal).toHaveBeenLastCalledWith('notebook', expect.objectContaining({ title: 'Synthetic lesson', generation_status: 'completed' }));
      expect(state.toast).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });
});
