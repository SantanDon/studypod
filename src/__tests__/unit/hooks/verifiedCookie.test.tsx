import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useContext } from 'react';
import { ApiService } from '@/services/apiService';
import { AuthProvider } from '@/contexts/AuthContext';
import { AuthContext } from '@/contexts/AuthContextInstance';
import { generateServerAiResponse, getServerAiAuthValue } from '@/lib/ai/serverAiClient';

vi.mock('@/services/apiService', () => ({ ApiService: {
  getUser: async () => ({ user: { id: 'returning', displayName: 'Test' } }),
  signout: vi.fn(async () => undefined),
} }));
vi.mock('@/services/localStorageService', () => ({ localStorageService: { setCurrentUser: vi.fn() } }));
vi.mock('@/stores/encryptionStore', () => ({ useEncryptionStore: {} }));

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

it.each([null, '{', 'full', 'denied'])('restores a verified cookie with damaged or missing storage (%s)', async stored => {
  const guest = 'guest_abcdef123456';
  localStorage.setItem('guest_id', guest);
  if (stored === 'full') {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError'); });
  } else if (stored) localStorage.setItem('currentSession', stored);
  const { result } = renderHook(() => useContext(AuthContext), { wrapper: AuthProvider });
  await waitFor(() => expect(result.current?.user?.id).toBe('returning'));
  expect(getServerAiAuthValue()).toBe('COOKIE_SESSION');
  if (stored === 'denied') {
    expect(localStorage.getItem('currentSession')).toBeTruthy();
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError'); });
  }
  await act(async () => { await result.current?.signOut(); });
  expect(result.current?.user).toBeNull();
  expect(getServerAiAuthValue()).toBe(guest);
});

it('keeps the sign-out action available after a network failure and allows retry', async () => {
  const { result } = renderHook(() => useContext(AuthContext), { wrapper: AuthProvider });
  await waitFor(() => expect(result.current?.user?.id).toBe('returning'));
  vi.mocked(ApiService.signout).mockRejectedValueOnce(new Error('Offline'));
  await act(async () => { await expect(result.current?.signOut()).rejects.toThrow('Offline'); });
  expect(result.current?.user?.id).toBe('returning');
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  await expect(generateServerAiResponse([])).rejects.toThrow('finish signing out');
  expect(fetchSpy).not.toHaveBeenCalled();
  await act(async () => { await result.current?.signOut(); });
  expect(result.current?.user).toBeNull();
});
