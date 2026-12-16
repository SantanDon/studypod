import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, renderHook, waitFor } from '@testing-library/react';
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
  expect(screen.getByRole("button", {name:"Retry sign-out"})).toBeTruthy();
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  await expect(generateServerAiResponse([])).rejects.toThrow('finish signing out');
  expect(fetchSpy).not.toHaveBeenCalled();
  cleanup();
  const restored = renderHook(() => useContext(AuthContext), {wrapper: AuthProvider});
  expect(restored.result.current).toBeNull();
  expect(() => getServerAiAuthValue()).toThrow("finish signing out");
  fireEvent.click(screen.getByRole("button", {name:"Retry sign-out"}));
  await waitFor(() => expect(restored.result.current?.user).toBeNull());
  expect(localStorage.getItem("studypod.signout.pending")).toBeNull();
});

it("hides a second tab during logout and clears it after confirmation", async () => {
  const {result} = renderHook(() => useContext(AuthContext), {wrapper:AuthProvider});
  await waitFor(() => expect(result.current?.user?.id).toBe("returning"));
  const key = "studypod.signout.pending";
  localStorage.setItem(key, "1");
  act(() => { window.dispatchEvent(new StorageEvent("storage", {key, newValue:"1"})); });
  expect(screen.getByRole("button", {name:"Retry sign-out"})).toBeTruthy();
  localStorage.removeItem(key);
  act(() => { window.dispatchEvent(new StorageEvent("storage", {key, newValue:null})); });
  expect(result.current?.user).toBeNull();
});
it("hides content immediately while the server is still signing out", async () => {
  const {result} = renderHook(() => useContext(AuthContext), {wrapper: AuthProvider});
  await waitFor(() => expect(result.current?.user?.id).toBe("returning"));
  let finish!: () => void;
  vi.mocked(ApiService.signout).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  let pending: Promise<unknown> | undefined;
  act(() => { pending = result.current?.signOut(); });
  expect(screen.getByRole("button", {name:"Signing out…"}).hasAttribute("disabled")).toBe(true);
  expect(() => getServerAiAuthValue()).toThrow("finish signing out");
  await act(async () => { finish(); await pending; });
  expect(result.current?.user).toBeNull();
});
