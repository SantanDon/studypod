import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAudiobookWorkspace } from "@/hooks/useAudiobookWorkspace";
import type { AudiobookJob } from "@/stores/audiobookStore";
import AudiobookView from "@/components/notebook/AudiobookView";
import { generateBrowserChapter } from "@/lib/tts/browserChapter";

const owner = vi.hoisted(() => ({ id: null as string | null, guestId: "guest", loading: false, revision: 1 }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    loading: owner.loading,
    user: owner.id ? { id: owner.id } : null,
    session: owner.id ? { access_token: String(owner.revision) } : null,
  }),
}));
vi.mock("@/hooks/useGuest", () => ({ useGuest: () => ({ guestId: owner.guestId }) }));
vi.mock("@/hooks/useNotebooks", () => ({ useNotebooks: () => ({ notebooks: [] }) }));
vi.mock("@/hooks/useNotebookUpdate", () => ({ useNotebookUpdate: () => ({}) }));
vi.mock("@/hooks/useSources", () => ({
  useSources: (notebookId: string) => ({
    sources: [{
      id: "book", notebook_id: notebookId, title: "Garden.txt", type: "text",
      content: "Chapter One\nSeeds.", processing_status: "completed",
    }],
  }),
}));
vi.mock("@/lib/tts/browserChapter", () => ({
  MAX_CHAPTER_CHARS: 6000,
  generateBrowserChapter: vi.fn(async () => new Blob(["recording"], { type: "audio/wav" })),
}));

describe("browser audiobook ownership", () => {
  beforeEach(() => {
    owner.id = "reader";
    owner.guestId = "guest";
    owner.loading = false;
    owner.revision = 1;
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true, json: async () => ({ capabilities: { enabled: false, fullGeneration: false } }),
    })));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:recording");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("offers local narration when the voice service omits its capabilities", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({}) })));
    render(<AudiobookView notebookId="same" />);
    expect(await screen.findByRole("button", { name: "Narrate section" })).toBeEnabled();
    expect(screen.queryByText(/Checking audiobook availability/)).toBeNull();
  });

  it("does not hydrate or change guest state until the session resolves", () => {
    owner.id = null;
    owner.guestId = "guest-restore";
    const { result, rerender } = renderHook(useAudiobookWorkspace);
    const guest = result.current.store;
    guest.getState().setSelectedVoice("guest voice");
    owner.loading = true;
    rerender();
    expect(result.current.listener).toBeNull();
    const pending = result.current.store;
    expect(pending.getState().selectedVoice).toBe("immersive_narrator");
    pending.getState().setSelectedVoice("unknown voice");
    owner.loading = false;
    rerender();
    expect(result.current.store.getState().selectedVoice).toBe("guest voice");
    expect(localStorage.getItem("unresolved")).toBeNull();
  });

  it("isolates persisted jobs, context, pronunciations and late replies even with identical IDs", async () => {
    const legacyKey = "studypod:audiobook-workspace";
    const job: AudiobookJob = {
      jobId: "same-job", notebookId: "same", bookId: "book", bookTitle: "Private",
      bookFileName: "owned.txt", status: "processing", progress: 10, outputFormat: "mp3",
      provider: "kokoro", voice: "narrator", style: "faithful",
    };
    const legacy = JSON.stringify({ state: { jobs: { book: job } }, version: 6 });
    localStorage.setItem(legacyKey, legacy);
    owner.id = "first-account";
    const { result, rerender } = renderHook(useAudiobookWorkspace);
    const first = result.current.store;
    const callbacks = first.getState();
    expect(callbacks.jobs).toEqual({});
    callbacks.upsertJob(job);
    callbacks.setReadingContext("same", { chapterTitle: "Private notes", chapterIndex: 0, isPlaying: false });
    callbacks.setPronunciations("book", [{ term: "Private", pronunciation: "private" }]);
    callbacks.setSelectedVoice("my narrator");
    owner.revision++;
    rerender();
    expect(result.current.store).toBe(first);

    owner.id = "second-account";
    rerender();
    const second = result.current.store;
    expect(second.getState()).toMatchObject({
      jobs: {}, pronunciationsByBook: {}, readingContextByNotebook: {}, selectedVoice: "immersive_narrator",
    });
    second.getState().upsertJob({ ...job, bookFileName: "second.txt", bookTitle: "Second" });
    callbacks.updateJob("book", { bookTitle: "Late update" }, "same-job");
    callbacks.setReadingContext("same", { chapterTitle: "Late notes", chapterIndex: 1, isPlaying: false });
    callbacks.setPronunciations("book", [{ term: "Late", pronunciation: "late" }]);
    await second.persist.rehydrate();
    expect(second.getState().jobs.book.bookTitle).toBe("Second");
    expect(second.getState().readingContextByNotebook).toEqual({});
    expect(second.getState().pronunciationsByBook).toEqual({});

    owner.id = null;
    owner.guestId = "first-account";
    rerender();
    expect(result.current.store.getState().jobs).toEqual({});
    owner.id = owner.guestId;
    rerender();
    await result.current.store.persist.rehydrate();
    expect(result.current.store.getState().jobs.book.bookTitle).toBe("Late update");
    expect(result.current.store.getState().readingContextByNotebook.same.chapterTitle).toBe("Late notes");
    expect(result.current.store.getState().pronunciationsByBook.book[0].term).toBe("Late");
    expect(localStorage.getItem(legacyKey)).toBe(legacy);
  });

  it("keeps playback and work through a refresh, then releases both on an account switch", async () => {
    const { rerender } = render(<AudiobookView notebookId="same" />);
    fireEvent.click(await screen.findByRole("button", { name: "Narrate section" }));
    const download = await screen.findByRole("link", { name: "Download WAV" });
    let pending!: AbortSignal;
    vi.mocked(generateBrowserChapter).mockImplementationOnce((_text, { signal }) =>
      new Promise((_resolve, reject) => {
        pending = signal;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Narrate section" }));
    expect(pending.aborted).toBe(false);

    owner.revision++;
    await act(async () => rerender(<AudiobookView notebookId="same" />));
    expect(pending.aborted).toBe(false);
    expect(download).toBeInTheDocument();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();

    owner.id = "other";
    await act(async () => rerender(<AudiobookView notebookId="same" />));
    expect(pending.aborted).toBe(true);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:recording");
    expect(screen.queryByRole("link", { name: "Download WAV" })).toBeNull();
    expect(screen.getByRole("button", { name: "Narrate section" })).toBeEnabled();
  });

  it("discards guest playback on guest changes and on sign-in even with matching IDs", async () => {
    owner.id = null;
    const { rerender } = render(<AudiobookView notebookId="same" />);
    for (const change of [() => { owner.guestId = "second"; }, () => { owner.id = owner.guestId; }]) {
      fireEvent.click(await screen.findByRole("button", { name: "Narrate section" }));
      await screen.findByRole("link", { name: "Download WAV" });
      change();
      await act(async () => rerender(<AudiobookView notebookId="same" />));
      expect(screen.queryByRole("link", { name: "Download WAV" })).toBeNull();
    }
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });
});
