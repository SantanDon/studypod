import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useWebsiteProcessing } from '@/hooks/useWebsiteProcessing';

const state = vi.hoisted(() => ({
  records: [] as Record<string, unknown>[],
  sources: 4,
  prompt: vi.fn(),
  extract: vi.fn(([url]: string[]) => [{ url, content: 'saved text', isValid: true, metadata: {} }]),
  process: vi.fn(),
  reserve: vi.fn((_id: string, save: () => unknown) => save()),
}));
vi.mock('@/hooks/useGuest', () => ({ useGuest: () => ({ createGuestSource: state.reserve, isGuest: true, usageAvailable: true, getNotebookUsage: () => ({ sources: state.sources }), showAuthPrompt: state.prompt }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ session: null }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/services/apiService', () => ({ ApiService: {} }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/hooks/useDocumentProcessing', () => ({ useDocumentProcessing: () => ({ processDocumentAsync: state.process }) }));
vi.mock('@/hooks/useNotebookGeneration', () => ({ useNotebookGeneration: () => ({ generateNotebookContentAsync: vi.fn() }) }));
vi.mock('@/services/localStorageService', () => ({ localStorageService: {
  getSources: (id: string) => state.records.filter(r => r.notebook_id === id),
  createSource: (record: object) => {
    const saved = { ...record, id: 'mine' };
    state.records.push(saved);
    return saved;
  },
  updateSource: (id: string, data: object) => Object.assign(state.records.find(r => r.id === id)!, data),
} }));
vi.mock('@/lib/extraction/webExtractor', () => ({
  extractMultipleWebContents: state.extract,
  sanitizeWebContent: (text: string) => text,
  validateWebContent: () => ({ isValid: true }),
}));

it('retries a failed guest website in place without a second charge or a URL cache', async () => {
  const url = 'https://example.org/lesson';
  state.records.push({ notebook_id: 'other', id: 'other', url, type: 'website', processing_status: 'failed' });
  state.process.mockRejectedValueOnce(new Error('interrupted')).mockResolvedValueOnce({});
  const hook = renderHook(() => useWebsiteProcessing());
  await act(async () => {
    expect(await hook.result.current.addWebsitesAsSources([url], 'book')).toBe(false);
    expect(state.records[1].processing_status).toBe('failed');
    state.sources = 5;
    expect(await hook.result.current.addWebsitesAsSources([url, 'https://example.org/new'], 'book')).toBe(false);
    expect(await hook.result.current.addWebsitesAsSources([url, url], 'book')).toBe(false);
    expect(state.extract).toHaveBeenCalledTimes(1);
    expect(state.prompt).toHaveBeenCalledTimes(2);
    expect(await hook.result.current.addWebsitesAsSources([url], 'book')).toBe(true);
  });
  expect(state.reserve).toHaveBeenCalledTimes(1);
  expect(state.records.map(r => r.processing_status)).toEqual(['failed', 'completed']);
  expect(state.process).toHaveBeenLastCalledWith(expect.objectContaining({ sourceId: 'mine', content: 'saved text' }));
  expect(localStorage.getItem('file_' + url)).toBeNull();
  hook.unmount();
});
