import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, renderHook, waitFor } from '@testing-library/react';
import { useContext } from 'react';
import { ApiService } from '@/services/apiService';
import { localStorageService } from '@/services/localStorageService';
import { AuthProvider } from '@/contexts/AuthContext';
import { AuthContext } from '@/contexts/AuthContextInstance';
import { generateServerAiResponse, getServerAiAuthValue } from '@/lib/ai/serverAiClient';

vi.mock('@/services/apiService', () => ({ ApiService: {
  getUser: async () => ({ user: { id: 'returning', displayName: 'Test' } }),
  signout: vi.fn(async () => undefined),
} }));
vi.mock('@/services/localStorageService', () => ({ localStorageService: { getCurrentUser: vi.fn(), setCurrentUser: vi.fn() } }));
vi.mock('@/stores/encryptionStore', () => ({ useEncryptionStore: {} }));

function blockStorage(...methods: string[]) {
  const store = localStorage;
  vi.stubGlobal("localStorage", new Proxy(store, {
    get(target, key) {
      if (methods.includes(String(key))) return () => { throw new DOMException("Blocked", "SecurityError"); };
      return Reflect.get(target, key);
    },
  }));
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

it.each([
  ['guest', 'guest', 'local', 'local'],
  ['guest', 'guest', 'other', undefined],
  ['guest', 'cloud', 'local', undefined],
  ['cloud', 'cloud', 'local', undefined],
])('only restores a matching guest when no cookie exists (%s, %s, %s)', async (type, savedType, id, expected) => {
  vi.spyOn(ApiService, 'getUser').mockResolvedValueOnce({ user: null });
  const user = { id: 'local', email: '', account_type: type, created_at: '' };
  vi.mocked(localStorageService.getCurrentUser).mockReturnValueOnce(user);
  localStorage.setItem('currentSession', JSON.stringify({ user: { ...user, id, account_type: savedType } }));
  const { result } = renderHook(() => useContext(AuthContext), { wrapper: AuthProvider });
  await waitFor(() => expect(result.current?.loading).toBe(false));
  expect(result.current?.user?.id).toBe(expected);
  expect(localStorage.getItem('currentSession') === null).toBe(type === 'cloud');
  expect(() => getServerAiAuthValue()).toThrow('Guest identity unavailable');
  localStorage.setItem('guest_id', 'guest_abcdef123456');
  expect(getServerAiAuthValue()).toBe('guest_abcdef123456');
});

it.each([null, '{', 'full', 'denied'])('restores a verified cookie with damaged or missing storage (%s)', async stored => {
  const guest = 'guest_abcdef123456';
  localStorage.setItem('guest_id', guest);
  if (stored === 'full') {
    blockStorage("setItem");
  } else if (stored) localStorage.setItem('currentSession', stored);
  const { result } = renderHook(() => useContext(AuthContext), { wrapper: AuthProvider });
  await waitFor(() => expect(result.current?.user?.id).toBe('returning'));
  expect(getServerAiAuthValue()).toBe('COOKIE_SESSION');
  if (stored === 'denied') {
    expect(localStorage.getItem('currentSession')).toBeTruthy();
    blockStorage("removeItem");
  }
  await act(async () => { await result.current?.signOut(); });
  expect(result.current?.user).toBeNull();
  expect(getServerAiAuthValue()).toBe(guest);
  expect(localStorage.getItem('studypod.signout.pending')).not.toBe('1');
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

it("keeps notebooks hidden after offline reload when local storage is blocked but cookies work", async () => {
  const {result} = renderHook(() => useContext(AuthContext), {wrapper: AuthProvider});
  await waitFor(() => expect(result.current?.user?.id).toBe("returning"));
  blockStorage("setItem", "getItem");
  vi.mocked(ApiService.signout).mockRejectedValueOnce(new Error("Offline"));
  await act(async () => { await expect(result.current?.signOut()).rejects.toThrow("Offline"); });
  cleanup();
  const restored = renderHook(() => useContext(AuthContext), {wrapper: AuthProvider});
  expect(restored.result.current).toBeNull();
  expect(document.cookie).toContain("studypod.signout.pending=1");
  fireEvent.click(screen.getByRole("button", {name:"Retry sign-out"}));
  await waitFor(() => expect(restored.result.current?.user).toBeNull());
  expect(document.cookie).not.toContain("studypod.signout.pending");
});
