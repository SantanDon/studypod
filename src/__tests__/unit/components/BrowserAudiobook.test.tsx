import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserAudiobook } from "@/components/notebook/BrowserAudiobook";
import { generateBrowserChapter } from "@/lib/tts/browserChapter";
import type { Source } from "@/hooks/useSources";

vi.mock("@/lib/tts/browserChapter", () => ({
  MAX_CHAPTER_CHARS: 6000,
  generateBrowserChapter: vi.fn(async () => new Blob(["test"], { type: "audio/wav" })),
}));

const book: Source = {
  id: "garden", notebook_id: "notebook", title: "Garden.txt", type: "text",
  content: "Chapter One\nSeeds.\nChapter Two\nRoses.", processing_status: "completed",
  created_at: "2026-01-01", updated_at: "2026-01-01",
};

function setupFolder() {
  const stream = { write: vi.fn(), close: vi.fn(), abort: vi.fn().mockResolvedValue(undefined) };
  const folders: Map<string, Blob>[] = [];
  const picker = vi.fn(async () => ({
    name: "Books",
    getDirectoryHandle: async (name: string) => {
      const files = new Map<string, Blob>();
      folders.push(files);
      return { name, getFileHandle: async (key: string, opts?: {create: boolean}) => {
        if (!files.has(key) && !opts?.create) throw new DOMException("Missing", "NotFoundError");
        const initial = files.get(key) || new Blob();
        files.set(key, initial);
        return {
          getFile: async () => files.get(key),
          createWritable: async () => {
            let pending: Blob;
            return {
              write: async (blob: Blob) => { pending = blob; await stream.write(blob); },
              close: async () => { await stream.close(); files.set(key, pending); },
              abort: stream.abort,
            };
          },
        };
      }};
    },
  }));
  vi.stubGlobal("showDirectoryPicker", picker);
  return { stream, folders, picker };
}

const three = {...book, content: book.content + "\nChapter Three\nTulips."};

async function interruptAfterFirst() {
  vi.mocked(generateBrowserChapter)
    .mockResolvedValueOnce(new Blob(["first"]))
    .mockImplementationOnce((_text, {signal, onProgress}) => new Promise((_resolve, reject) => {
      onProgress(0, 1);
      signal.addEventListener("abort", () => reject(signal.reason), {once: true});
    }));
  fireEvent.click(screen.getByRole("button", {name: "Save whole book to folder"}));
  await screen.findByText(/Section 2 of \d · Preparing voice/);
  fireEvent.click(screen.getByRole("button", {name: "Cancel"}));
  await screen.findByText("Stopped.");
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
    const { stream, folders } = setupFolder();
    render(<BrowserAudiobook sources={[book]} />);
    expect(screen.getByText(/about 93 MB/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Save whole book to folder" }));
    expect(await screen.findByText("Saved 2 sections as WAV files.")).toBeVisible();
    expect(stream.close).toHaveBeenCalledTimes(2);
    expect([...folders[0].keys()]).toEqual(["0001 - Garden.wav", "0002 - Garden.wav"]);
    expect(screen.getByText(/^Books \/ StudyPod Garden .+/)).not.toBeVisible();
    fireEvent.click(screen.getByText("Saved folder location"));
    expect(screen.getByText(/^Books \/ StudyPod Garden .+/)).toBeVisible();
    expect(screen.queryByText(/before closing/)).toBeNull();
    expect(screen.queryByText(/93 MB/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Narrate section" }));
    expect(await screen.findByText(/Download this WAV before closing/)).toBeVisible();
    expect(screen.queryByText(/^Books \//)).toBeNull();
  });

  it("continues in the original folder after Cancel and counts all closed files", async () => {
    const { folders, picker, stream } = setupFolder();
    render(<BrowserAudiobook sources={[three]} />);
    await interruptAfterFirst();
    expect(screen.getByText(/Saved 1 section\. Continue from section 2 in the same folder/)).toBeVisible();
    const first = folders[0].get("0001 - Garden.wav");
    expect(first).toBeDefined();
    expect(folders[0].size).toBe(1);
    fireEvent.click(screen.getByRole("button", {name: "Save from here to end"}));
    expect(await screen.findByText("Saved 3 sections as WAV files.")).toBeVisible();
    expect(picker).toHaveBeenCalledTimes(1);
    expect(folders).toHaveLength(1);
    expect([...folders[0].keys()]).toEqual(["0001 - Garden.wav", "0002 - Garden.wav", "0003 - Garden.wav"]);
    expect(folders[0].get("0001 - Garden.wav")).toBe(first);
    expect(stream.close).toHaveBeenCalledTimes(3);
  });

  it("leaves a conflicting file alone and accounts for both folders after an explicit new choice", async () => {
    const { folders, stream, picker } = setupFolder();
    render(<BrowserAudiobook sources={[three]} />);
    await interruptAfterFirst();
    const userFile = new Blob(["existing"]);
    folders[0].set("0002 - Garden.wav", userFile);
    fireEvent.click(screen.getByRole("button", {name: "Save from here to end"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("already exists");
    expect(stream.write).toHaveBeenCalledTimes(1);
    expect(picker).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", {name: "Choose a new folder"}));
    expect(await screen.findByText("Saved 3 sections as WAV files across 2 folders.")).toBeVisible();
    expect(folders[0].get("0002 - Garden.wav")).toBe(userFile);
    expect([...folders[1].keys()]).toEqual(["0002 - Garden.wav", "0003 - Garden.wav"]);
    expect(screen.getByText("1 section")).toBeVisible();
    expect(screen.getByText("2 sections")).toBeVisible();
    const paths = screen.getAllByText(/^Books \/ StudyPod Garden /);
    expect(paths).toHaveLength(2);
    expect(paths[0].textContent).not.toBe(paths[1].textContent);
  });

  it("lets a book resume with just one section left", async () => {
    const { folders } = setupFolder();
    render(<BrowserAudiobook sources={[book]} />);
    await interruptAfterFirst();
    fireEvent.click(screen.getByRole("button", {name: "Save last section to folder"}));
    expect(await screen.findByText("Saved 2 sections as WAV files.")).toBeVisible();
    expect(folders[0].size).toBe(2);
  });

  it("counts a committed file when Cancel races the close operation", async () => {
    const { folders, stream } = setupFolder();
    let finish!: () => void;
    stream.close.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    render(<BrowserAudiobook sources={[book]} />);
    fireEvent.click(screen.getByRole("button", {name: "Save whole book to folder"}));
    await vi.waitFor(() => expect(stream.close).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", {name: "Cancel"}));
    finish();
    await screen.findByText("Stopped.");
    expect(screen.getByText(/Saved 1 section\. Continue from section 2/)).toBeVisible();
    expect(folders[0].get("0001 - Garden.wav")?.size).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", {name: "Save last section to folder"}));
    expect(await screen.findByText("Saved 2 sections as WAV files.")).toBeVisible();
    expect(stream.close).toHaveBeenCalledTimes(2);
  });

  it("does not continue in a previous book’s folder when titles match", async () => {
    const { folders, picker } = setupFolder();
    render(<BrowserAudiobook sources={[three, {...three, id: "other"}]} />);
    await interruptAfterFirst();
    fireEvent.change(screen.getByRole("combobox", {name: "Book or source"}), {target: {value: "other"}});
    fireEvent.change(screen.getByRole("combobox", {name: "Section 1 of 3"}), {target: {value: "1"}});
    expect(screen.queryByText(/Continue from section/)).toBeNull();
    fireEvent.click(screen.getByRole("button", {name: "Save from here to end"}));
    expect(await screen.findByText("Saved 2 sections as WAV files.")).toBeVisible();
    expect(picker).toHaveBeenCalledTimes(2);
    expect(folders[0].size).toBe(1);
    expect(folders[1].size).toBe(2);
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
