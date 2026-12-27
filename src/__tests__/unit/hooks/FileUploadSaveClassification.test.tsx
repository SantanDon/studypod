import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ guest: false, process: vi.fn(), extract: vi.fn(), save: vi.fn(), toast: vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: mocks.guest ? null : { id: 'owner-a' }, session: mocks.guest ? null : { access_token: 'synthetic-session' } }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/services/apiService', () => ({ API_BASE_URL: '/api', ApiService: { updateSource: mocks.save } }));
vi.mock('@/hooks/useAuthState', () => ({ useAuthState: () => ({}) }));
vi.mock('@/stores/encryptionStore', () => ({ useEncryptionStore: () => ({ isUnlocked: false }) }));
vi.mock('@/services/encryptionService', () => ({ encryptionService: {} }));
vi.mock('@/lib/sync/syncManager', () => ({ getSyncManager: () => ({ queueSync: async () => {} }) }));
vi.mock('@/hooks/useDocumentProcessing', () => ({ useDocumentProcessing: () => ({ processDocumentAsync: mocks.process }) }));
vi.mock('@/hooks/useNotebookGeneration', () => ({ useNotebookGeneration: () => ({ generateNotebookContentAsync: vi.fn() }) }));
vi.mock('@/hooks/useNotebookUpdate', () => ({ useNotebookUpdate: () => ({ updateNotebook: vi.fn() }) }));
vi.mock('@/hooks/useWebsiteProcessing', () => ({ useWebsiteProcessing: () => ({}) }));
vi.mock('@/hooks/useYoutubeProcessing', () => ({ useYoutubeProcessing: () => ({}) }));
vi.mock('@/lib/extraction/documentExtractor', () => ({ extractContent: mocks.extract, getFileCategory: () => 'document' }));
vi.mock('@/lib/extraction/contentValidator', () => ({ validateDocumentContent: async () => ({ isValid: true, isHighQuality: true, issues: [] }) }));
vi.mock('@/lib/ai/ollamaService', () => ({ isReadableText: () => true }));
import { useFileUpload } from '@/hooks/useFileUpload';
import { GuestProvider } from '@/contexts/GuestContext';
import { useGuest } from '@/hooks/useGuest';
import { useAddSourcesHandlers } from '@/components/notebook/hooks/useAddSourcesHandlers';
import { localStorageService } from '@/services/localStorageService';
import { readUploadInterruptions } from '@/lib/sources/sourceUploadInterruption';

beforeEach(() => {
  mocks.guest = false; vi.clearAllMocks(); localStorage.clear();
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:synthetic-upload', revokeObjectURL: vi.fn() });
  mocks.extract.mockResolvedValue({ content: 'Cedar has seventeen blue trays.', chunks: ['Cedar has seventeen blue trays.'], metadata: { extractionMethod: 'text' } });
  mocks.save.mockRejectedValue(new Error('connection unavailable'));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function upload() {
  const { result } = renderHook(() => useFileUpload());
  let outcome: Awaited<ReturnType<typeof result.current.uploadFile>>;
  await act(async () => { outcome = await result.current.uploadFile(new File(['synthetic'], 'cedar.txt', { type: 'text/plain' }), 'notebook', 'source'); });
  return outcome!;
}
describe('file upload persistence classification', () => {
  it('keeps a guest book in the source without persisting duplicate text or chunks', async () => {
    mocks.guest = true;
    const guestSave = vi.spyOn(localStorageService, 'updateSource').mockReturnValue({ id: 'source' } as NonNullable<ReturnType<typeof localStorageService.updateSource>>);
    const content = 'A passage from a long book. '.repeat(42000);
    mocks.extract.mockResolvedValue({ content, chunks: [content], metadata: { extractionMethod: 'text' } });
    const outcome = await upload();
    if (!outcome.success) throw new Error('Upload failed');
    expect(guestSave.mock.calls[0][1].content).toBe(content);
    expect(guestSave.mock.calls[0][1].metadata).not.toHaveProperty('chunks');
    expect(outcome.metadata).not.toHaveProperty('chunks');
    expect(outcome.chunks).toEqual([content]);
    expect(localStorage.length).toBe(0);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('returns only the failed second book slot when a guest reaches browser capacity', async () => {
    mocks.guest = true;
    vi.stubGlobal('navigator', { locks: { request: (_name: string, run: () => Promise<unknown>) => run() } });
    vi.stubGlobal('indexedDB', undefined);
    localStorage.setItem('guest_id', 'guest_test');
    localStorage.setItem('notebooks', JSON.stringify([{ id: 'notebook', user_id: 'guest_test', title: 'Library' }]));
    localStorage.setItem('guest_mode_data', JSON.stringify({
      usage: { notebooks: 1, messages: 7 }, notebookUsage: { notebook: { sources: 0, messages: 7 } },
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}><GuestProvider>{children}</GuestProvider></QueryClientProvider>
    );
    const { result, unmount } = renderHook(() => ({
      guest: useGuest(), handler: useAddSourcesHandlers('notebook', vi.fn(), false),
    }), { wrapper });
    await waitFor(() => expect(result.current.guest.isGuest).toBe(true));
    mocks.process.mockImplementation(async ({ sourceId }: { sourceId: string }) => {
      localStorageService.updateSource(sourceId, { processing_status: 'completed' });
      return { sourceId, status: 'completed' };
    });
    async function addBook(name: string, content: string) {
      mocks.extract.mockResolvedValue({ content, chunks: [content], metadata: { extractionMethod: 'text' } });
      let saved: boolean | void;
      await act(async () => {
        saved = await result.current.handler.handleFileUpload([new File([content], name, { type: 'text/plain' })], true);
      });
      return saved!;
    }
    const first = 'A passage from a long book. '.repeat(42000);
    expect(await addBook('first.txt', first)).toBe(true);
    const before = localStorageService.getSources('notebook');
    expect(before).toHaveLength(1);
    expect(before[0].content === first).toBe(true);
    const previous = result.current.guest.getNotebookUsage('notebook');
    expect(previous).toMatchObject({ sources: 1, messages: 7 });
    expect(await addBook('second.txt', 'Second passage from a long book. '.repeat(42000))).toBe(false);
    const after = localStorageService.getSources('notebook');
    expect(after.map(s => [s.id, s.processing_status])).toEqual([[before[0].id, 'completed']]);
    expect(JSON.stringify(before) === JSON.stringify(after)).toBe(true);
    expect(result.current.guest.getNotebookUsage('notebook')).toEqual(previous);
    expect(result.current.guest.usage.sources).toBe(1);
    expect(readUploadInterruptions({ kind: 'guest', ownerId: 'guest_test', notebookId: 'notebook' })).toEqual([]);
    expect(mocks.process).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringMatching(/second.txt.*browser storage.*single chapter/i),
    }));
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(mocks.save).not.toHaveBeenCalled();
    unmount();
    client.clear();
  }, 15000);

  it('returns the same complete metadata that was acknowledged by the account save', async () => {
    mocks.save.mockResolvedValue({});
    const outcome = await upload();
    expect(outcome.success).toBe(true);
    if (!outcome.success) throw new Error('Upload failed');
    expect(outcome.metadata).toEqual(mocks.save.mock.calls[0][2].metadata);
    expect(outcome.metadata).toMatchObject({ extractionMethod: 'text', fileCategory: 'document', validation: { isValid: true }, chunks: ['Cedar has seventeen blue trays.'] });
  });
  it('classifies an extracted-content save failure without caching authenticated source text', async () => {
    expect(await upload()).toMatchObject({ success: false, failureCode: 'SOURCE_SAVE_FAILED', failureStage: 'saving' });
    expect(mocks.save).toHaveBeenCalledWith('notebook', 'source', expect.objectContaining({ content: 'Cedar has seventeen blue trays.' }), 'synthetic-session');
    expect(localStorage.length).toBe(0);
  });
  it('keeps extraction rejection distinct and never calls the source save', async () => {
    mocks.extract.mockRejectedValue(new Error('Corrupt DOCX archive'));
    const outcome = await upload();
    expect(outcome).toMatchObject({ success: false, error: 'Corrupt DOCX archive' });
    expect(outcome).not.toHaveProperty('failureCode');
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
