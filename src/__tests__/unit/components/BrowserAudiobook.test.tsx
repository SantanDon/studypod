import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserAudiobook } from "@/components/notebook/BrowserAudiobook";
import type { Source } from "@/hooks/useSources";

vi.mock("@/lib/tts/browserChapter", () => ({
  MAX_CHAPTER_CHARS: 6000,
  generateBrowserChapter: async () => new Blob(["test"], { type: "audio/wav" }),
}));

const book: Source = {
  id: "garden", notebook_id: "notebook", title: "Garden.txt", type: "text",
  content: "Chapter One\nSeeds.\nChapter Two\nRoses.", processing_status: "completed",
  created_at: "2026-01-01", updated_at: "2026-01-01",
};

function setupFolder() {
  const stream = { write: vi.fn(), close: vi.fn(), abort: vi.fn().mockResolvedValue(undefined) };
  const getFileHandle = vi.fn().mockResolvedValue({ createWritable: async () => stream });
  vi.stubGlobal("showDirectoryPicker", async () => ({
    name: "Books",
    getDirectoryHandle: async (name: string) => ({ name, getFileHandle }),
  }));
  return { stream, getFileHandle };
}

describe("browser audiobook save feedback", () => {
  beforeEach(() => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:recording");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows the actual folder after writing each WAV and resets the guidance for a new recording", async () => {
    const { stream, getFileHandle } = setupFolder();
    render(<BrowserAudiobook sources={[book]} />);
    expect(screen.getByText(/about 93 MB/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Save whole book to folder" }));
    expect(await screen.findByText("Saved 2 sections as WAV files.")).toBeVisible();
    expect(stream.close).toHaveBeenCalledTimes(2);
    expect(getFileHandle.mock.calls.map(([name]) => name)).toEqual(["0001 - Garden.wav", "0002 - Garden.wav"]);
    expect(screen.getByText(/^Books \/ StudyPod Garden .+/)).not.toBeVisible();
    fireEvent.click(screen.getByText("Saved folder location"));
    expect(screen.getByText(/^Books \/ StudyPod Garden .+/)).toBeVisible();
    expect(screen.queryByText(/before closing/)).toBeNull();
    expect(screen.queryByText(/93 MB/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Narrate section" }));
    expect(await screen.findByText(/Download this WAV before closing/)).toBeVisible();
    expect(screen.queryByText(/^Books \//)).toBeNull();
  });

  it("acknowledges a requested download without claiming it was saved or revoking playback", async () => {
    render(<BrowserAudiobook sources={[book]} />);
    fireEvent.click(screen.getByRole("button", { name: "Narrate section" }));
    const link = await screen.findByRole("link", { name: "Download WAV" });
    expect(link).toHaveAttribute("download", "0001 - Garden.wav");
    link.addEventListener("click", e => e.preventDefault(), { once: true });
    fireEvent.click(link);
    expect(screen.getByText(/Download requested.*0001 - Garden\.wav/)).toBeVisible();
    expect(screen.queryByText(/before closing|Saved folder location/)).toBeNull();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Narrate section" }));
    expect(await screen.findByText(/Download this WAV before closing/)).toBeVisible();
    expect(screen.queryByText(/Download requested/)).toBeNull();
  });

  it("keeps the last saved recording visible when the next file cannot be closed", async () => {
    const { stream } = setupFolder();
    stream.close.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Disk full"));
    render(<BrowserAudiobook sources={[book]} />);
    fireEvent.click(screen.getByRole("button", { name: "Save whole book to folder" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Disk full");
    expect(screen.queryByText(/Saved 2 sections/)).toBeNull();
    fireEvent.click(screen.getByText("Saved folder location"));
    expect(screen.getByText(/^Books \/ StudyPod Garden .+/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Download WAV" })).toHaveAttribute("download", "0001 - Garden.wav");
    expect(screen.queryByText(/before closing/)).toBeNull();
  });
});
