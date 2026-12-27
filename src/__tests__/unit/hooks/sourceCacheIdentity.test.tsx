import React from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSources } from "@/hooks/useSources";
import { useTextPaste } from "@/hooks/useTextPaste";
import { sourceQueryKey } from "@/hooks/useSourceOwner";

const state = vi.hoisted(() => ({
  account: "A", guest: "", session: "A", loading: false, localOwner: "A",
  fetch: vi.fn(), create: vi.fn(), update: vi.fn(), readLocal: vi.fn(),
  toast: vi.fn(), generate: vi.fn(),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({
  user: state.account ? { id: state.account } : null,
  loading: state.loading,
  session: state.session ? { user: { id: state.session }, access_token: "cookie-marker" } : null,
}) }));
vi.mock("@/hooks/useAuthState", () => ({ useAuthState: () => ({
  authMethod: state.account ? "legacy" : "none", user: state.account ? { id: state.account } : null,
}) }));
vi.mock("@/hooks/useGuest", () => ({ useGuest: () => ({ isGuest: !state.account, guestId: state.guest }) }));
vi.mock("@/services/apiService", () => ({ ApiService: {
  fetchSources: state.fetch, createSource: state.create, updateSource: state.update,
} }));
vi.mock("@/services/localStorageService", () => ({ localStorageService: {
  getSources: state.readLocal, getNotebook: () => ({ user_id: state.localOwner }),
} }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: state.toast }) }));
vi.mock("@/hooks/useNotebookGeneration", () => ({ useNotebookGeneration: () => ({
  generateNotebookContentAsync: state.generate,
}) }));
vi.mock("@/lib/extraction/contentValidator", () => ({ validateDocumentContent: async () => ({
  isValid: true, isHighQuality: true,
}) }));

const record = (title: string) => ({ id: "same-source", notebook_id: "shared", title, type: "text", processing_status: "completed" });
const accountKey = (id: string) => sourceQueryKey("shared", { kind: "account", id });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

let client: QueryClient;
function mount() {
  return renderHook(() => ({ ...useSources("shared"), ...useTextPaste() }), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(state, { account: "A", session: "A", guest: "", loading: false, localOwner: "A" });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  state.fetch.mockImplementation(async () => [record(state.account)]);
  state.readLocal.mockImplementation(() => [record("Guest")]);
});
afterEach(() => { cleanup(); client.clear(); });

describe("source cache ownership", () => {
  it("does not expose old rows or a pending response after switching accounts in the same notebook", async () => {
    const pending = deferred<ReturnType<typeof record>[]>();
    const next = deferred<ReturnType<typeof record>[]>();
    client.setQueryData(accountKey("A"), [record("A cached")]);
    state.fetch.mockImplementation(() => state.account === "A" ? pending.promise : next.promise);
    const { result, rerender } = mount();
    expect(result.current.sources[0].title).toBe("A cached");
    state.account = state.session = "B";
    rerender();
    expect(result.current.sources).toEqual([]);
    await act(async () => { next.resolve([record("B")]); });
    await waitFor(() => expect(result.current.sources[0]?.title).toBe("B"));
    await act(async () => { pending.resolve([record("A late")]); });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(result.current.sources[0].title).toBe("B");
    expect(JSON.stringify(client.getQueryCache().getAll().map(query => query.queryKey))).not.toContain("cookie-marker");
  });

  it("isolates a guest from an account with the same ID and enforces local notebook ownership", async () => {
    const pending = deferred<ReturnType<typeof record>[]>();
    state.fetch.mockReturnValue(pending.promise);
    const { result, rerender } = mount();
    state.account = state.session = "";
    state.guest = "A";
    rerender();
    await waitFor(() => expect(result.current.sources[0]?.title).toBe("Guest"));
    await act(async () => { pending.resolve([record("A late")]); });
    expect(result.current.sources[0].title).toBe("Guest");
    state.guest = "B";
    rerender();
    expect(result.current.sources).toEqual([]);
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.sources).toEqual([]);
  });

  it("waits for resolved identity and matching session before fetching", async () => {
    state.loading = true;
    const { result, rerender } = mount();
    expect(result.current.isLoading).toBe(true);
    state.loading = false;
    state.account = "B";
    rerender();
    expect(state.fetch).not.toHaveBeenCalled();
    expect(state.readLocal).not.toHaveBeenCalled();
    state.session = "B";
    rerender();
    await waitFor(() => expect(result.current.sources[0]?.title).toBe("B"));
  });

  it.each(["add", "update", "paste"])("ignores a late %s completion for the next listener", async action => {
    const pending = deferred<ReturnType<typeof record>>();
    state.create.mockReturnValue(pending.promise);
    state.update.mockReturnValue(pending.promise);
    state.fetch.mockResolvedValueOnce([]);
    const persisted = vi.fn();
    const { result, rerender } = mount();
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    let save!: Promise<unknown>;
    act(() => {
      save = action === "paste" ? result.current.pasteTextAsSource("sample", "shared", "A", persisted)
        : action === "add" ? result.current.addSourceAsync({ notebookId: "shared", title: "A", type: "text" })
        : result.current.updateSourceAsync({ sourceId: "same-source", updates: { title: "A" } });
    });
    await waitFor(() => expect(action === "update" ? state.update : state.create).toHaveBeenCalled());
    state.account = state.session = "B";
    rerender();
    await waitFor(() => expect(result.current.sources[0]?.title).toBe("B"));
    expect(result.current.isProcessing).toBe(false);
    const requests = state.fetch.mock.calls.length;
    await act(async () => { pending.resolve(record("A late")); await save; });
    expect(result.current.sources[0].title).toBe("B");
    expect(state.fetch).toHaveBeenCalledTimes(requests);
    expect(persisted).not.toHaveBeenCalled();
    expect(state.generate).not.toHaveBeenCalled();
    expect(state.toast).not.toHaveBeenCalled();
  });

  it("pastes under the active account and consults only that account's cache for first-source generation", async () => {
    client.setQueryData(accountKey("B"), [record("B")]);
    state.fetch.mockResolvedValue([]);
    state.create.mockResolvedValue(record("A first"));
    const persisted = vi.fn();
    const { result } = mount();
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    const changes: string[] = [];
    const stop = client.getQueryCache().subscribe(() => {
      const rows = client.getQueryData<{ title: string }[]>(accountKey("A"));
      if (rows?.[0]) changes.push(rows[0].title);
    });
    await act(async () => { await result.current.pasteTextAsSource("sample", "shared", "A first", persisted); });
    stop();
    expect(changes).toContain("A first");
    expect(persisted).toHaveBeenCalledOnce();
    expect(state.generate).toHaveBeenCalledOnce();
    expect(client.getQueryData(accountKey("B"))).toEqual([record("B")]);
  });
});
