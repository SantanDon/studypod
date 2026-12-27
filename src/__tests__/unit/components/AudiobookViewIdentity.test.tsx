import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AudiobookView from "@/components/notebook/AudiobookView";
import { generateBrowserChapter } from "@/lib/tts/browserChapter";

const owner = vi.hoisted(() => ({ id: null as string | null, guestId: "guest", revision: 1 }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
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
