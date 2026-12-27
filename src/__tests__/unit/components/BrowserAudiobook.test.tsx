import { webcrypto } from "node:crypto";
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

async function interruptAfter(saved = 1) {
  for (let i = 0; i < saved; i++) {
    vi.mocked(generateBrowserChapter).mockResolvedValueOnce(new Blob(["section " + (i + 1)]));
  }
  vi.mocked(generateBrowserChapter)
    .mockImplementationOnce((_text, {signal, onProgress}) => new Promise((_resolve, reject) => {
      onProgress(0, 1);
      signal.addEventListener("abort", () => reject(signal.reason), {once: true});
    }));
  fireEvent.click(screen.getByRole("button", {name: "Save whole book to folder"}));
  await screen.findByText(new RegExp("Section " + (saved + 1) + " of \\d · Preparing voice"));
  fireEvent.click(screen.getByRole("button", {name: "Cancel"}));
  await screen.findByText("Stopped.");
}

describe("saved sections on this device", () => {
  const wav = (name: string) => new File(["audio"], name, { type: "audio/wav" });
  function choose(files: File[]) {
    fireEvent.change(screen.getByLabelText("Choose saved WAV sections"), { target: { files } });
  }
  beforeEach(() => {
    vi.spyOn(URL, "createObjectURL").mockImplementation(file => "blob:" + (file as File).name);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sessionStorage.clear(); });

  it("resumes the same selection and listener, never storing raw names, and clears the last bookmark", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const files = [wav("1 Private.wav"), wav("2 Private.wav")];
    const open = (scope: string) => render(<BrowserAudiobook listenerScope={scope} sources={[]} />);
    const ready = (audio: HTMLAudioElement) => {
      Object.defineProperty(audio, "readyState", {value: 1});
      Object.defineProperty(audio, "duration", {value: 90});
      fireEvent.loadedMetadata(audio);
    };
    let view = open("alice");
    choose(files);
    await screen.findByLabelText("Saved section 1 Private.wav");
    fireEvent.click(screen.getByLabelText("Next section"));
    const audio = screen.getByLabelText<HTMLAudioElement>("Saved section 2 Private.wav");
    ready(audio);
    audio.currentTime = 36.25;
    fireEvent.pause(audio);
    view.unmount();
    expect(JSON.stringify(sessionStorage)).not.toMatch(/alice|Private/);
    expect(sessionStorage.length).toBe(1);
    view = open("bob");
    choose(files);
    await screen.findByLabelText("Saved section 1 Private.wav");
    view.unmount();
    view = open("alice");
    choose([files[0], wav("3 Private.wav")]);
    await screen.findByLabelText("Saved section 1 Private.wav");
    view.unmount();
    view = open("alice");
    choose([...files].reverse());
    const resumed = await screen.findByLabelText<HTMLAudioElement>("Saved section 2 Private.wav");
    ready(resumed);
    expect(resumed.currentTime).toBe(36.25);
    fireEvent.ended(resumed);
    view.unmount();
    expect(sessionStorage.length).toBe(0);
  });

  it("plays from the beginning when bookmark storage is disabled", async () => {
    vi.stubGlobal("crypto", webcrypto);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const view = render(<BrowserAudiobook listenerScope="alice" sources={[]} />);
    choose([wav("1.wav")]);
    await screen.findByLabelText("Saved section 1.wav");
    view.unmount();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });

  it("separates the playing book from the selected text and restores it on close", () => {
    const view = render(<BrowserAudiobook sources={[book]} />);
    choose([wav("001 - The Republic - Commentary.wav"), wav("002 - The Republic - BOOK I.wav")]);
    expect(screen.getByRole("heading", {name: "The Republic"})).toBeVisible();
    expect(screen.getByLabelText("Book or source")).not.toBeVisible();
    expect(screen.getByLabelText("Jump to saved section")).toHaveDisplayValue("001 - Commentary");
    fireEvent.click(screen.getByLabelText("Close playlist"));
    expect(screen.getByLabelText("Book or source")).toBeVisible();
    choose([wav("001 - The Republic - First.wav"), wav("002 - Garden - Last.wav")]);
    expect(screen.getByRole("heading", {name: "Saved sections"})).toBeVisible();
    view.rerender(<BrowserAudiobook listenerScope="different" sources={[book]} />);
    expect(screen.getByLabelText("Book or source")).toBeVisible();
    expect(screen.queryByLabelText("Close playlist")).toBeNull();
  });

  it("plays numeric order, advances, skips and stops at the end without uploading", () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    render(<BrowserAudiobook sources={[]} />);
    expect(screen.getByRole("button", { name: "Play saved sections" })).toHaveAccessibleDescription(/stay on this device/);
    choose([wav("10 - BOOK X.WAV"), wav("02 - BOOK I.wav"), wav("1 - BOOK I.wav")]);
    const audio = screen.getByLabelText("Saved section 1 - BOOK I.wav");
    expect(audio).toHaveAttribute("src", "blob:1 - BOOK I.wav");
    expect(screen.getByRole("button", {name: "Previous section"})).toBeDisabled();
    fireEvent.ended(audio);
    expect(screen.getByText("Track 2 of 3 · 02 - BOOK I.wav")).toBeVisible();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:1 - BOOK I.wav");
    fireEvent.click(screen.getByRole("button", {name: "Previous section"}));
    expect(audio).toHaveAttribute("src", "blob:1 - BOOK I.wav");
    fireEvent.click(screen.getByRole("button", {name: "Next section"}));
    expect(audio).toHaveAttribute("src", "blob:02 - BOOK I.wav");
    fireEvent.change(screen.getByLabelText("Jump to saved section"), {target: {value: "2"}});
    expect(screen.getByRole("button", {name: "Next section"})).toBeDisabled();
    fireEvent.ended(audio);
    expect(screen.getByText("Playlist finished · 10 - BOOK X.WAV")).toBeVisible();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(5);
    fireEvent.click(screen.getByRole("button", {name: "Close playlist"}));
    expect(screen.getByRole("button", {name: "Play saved sections"})).toHaveFocus();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(5);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps only one URL for 214 virtual large files and releases it on book change and unmount", () => {
    const files = Array.from({ length: 214 }, (_, i) =>
      Object.defineProperty(wav((i + 1) + ".wav"), "size", { value: 16 * 1024 * 1024 }));
    const {unmount} = render(<BrowserAudiobook sources={[book, {...book, id: "other"}]} />);
    choose(files);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).toHaveBeenCalledWith(files[0]);
    fireEvent.change(screen.getByLabelText("Jump to saved section"), {target: {value: "213"}});
    expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
    expect(URL.createObjectURL).toHaveBeenLastCalledWith(files[213]);
    expect(vi.mocked(URL.revokeObjectURL).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(URL.createObjectURL).mock.invocationCallOrder[1]);
    fireEvent.change(screen.getByLabelText("Book or source"), {target: {value: "other"}});
    expect(screen.queryByLabelText("Jump to saved section")).toBeNull();
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(2);
    expect(URL.revokeObjectURL).toHaveBeenLastCalledWith("blob:214.wav");
    choose([wav("again.wav")]);
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenLastCalledWith("blob:again.wav");
  });

  it("keeps the current playlist when given invalid files and lets listeners recover if autoplay is blocked", async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException("blocked", "NotAllowedError"));
    const {unmount} = render(<BrowserAudiobook sources={[]} />);
    choose([wav("start.wav")]);
    expect(await screen.findByRole("alert")).toHaveTextContent("Press Play");
    const audio = screen.getByLabelText("Saved section start.wav");
    fireEvent.play(audio);
    expect(screen.queryByRole("alert")).toBeNull();
    choose([wav("other.txt")]);
    expect(screen.getByRole("alert")).toHaveTextContent("Choose WAV files only");
    expect(audio).toHaveAttribute("src", "blob:start.wav");
    fireEvent.error(audio);
    expect(screen.getByRole("alert")).toHaveTextContent("Check the WAV file");
    choose([wav("replacement.wav")]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:start.wav");
    expect(audio).toHaveAttribute("src", "blob:replacement.wav");
    unmount();
  });
});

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
    expect(screen.getByLabelText("Garden · Chapter Two · Section 2 of 2")).toHaveAccessibleDescription("The player and download are for this section only.");
    expect(screen.getByRole("link", {name: "Download WAV"})).toHaveAccessibleDescription(/this section only/);
    expect(stream.close).toHaveBeenCalledTimes(2);
    expect([...folders[0].keys()]).toEqual(["0001 - Garden - Chapter One.wav", "0002 - Garden - Chapter Two.wav"]);
    expect(screen.getByText(/^Books \/ StudyPod Garden .+/)).not.toBeVisible();
    fireEvent.click(screen.getByText("Saved folder location"));
    expect(screen.getByText(/^Books \/ StudyPod Garden .+/)).toBeVisible();
    expect(screen.queryByText(/before closing/)).toBeNull();
    expect(screen.queryByText(/93 MB/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Narrate section" }));
    expect(await screen.findByText(/Download this WAV before closing/)).toBeVisible();
    expect(screen.queryByText(/this section only/)).toBeNull();
    expect(screen.queryByText(/^Books \//)).toBeNull();
  });

  it("offers a fresh save when cancellation happens before the first file closes", async () => {
    const { folders } = setupFolder();
    render(<BrowserAudiobook sources={[three]} />);
    await interruptAfter(0);
    expect(screen.getByRole("status")).toHaveTextContent(/^Stopped\.$/);
    expect(screen.queryByRole("button", {name: /Resume saving/})).toBeNull();
    expect(screen.getByRole("button", {name: "Save whole book to folder"})).toBeEnabled();
    expect(folders[0].size).toBe(0);
  });

  it("continues in the original folder after Cancel and counts all closed files", async () => {
    const { folders, picker, stream } = setupFolder();
    render(<BrowserAudiobook sources={[three]} />);
    await interruptAfter();
    expect(screen.getByRole("status")).toHaveTextContent("Stopped. Saved 1 section. The rest will go in the same folder.");
    const resume = screen.getByRole("button", {name: "Resume saving from section 2"});
    expect(resume).toHaveFocus();
    expect(resume).toHaveClass("bg-primary");
    expect(screen.getAllByRole("button")[0]).toBe(resume);
    expect(screen.getByRole("button", {name: "Narrate section"})).not.toHaveClass("bg-primary");
    expect(screen.queryByRole("button", {name: "Save from here to end"})).toBeNull();
    expect(screen.getByLabelText("Garden · Chapter One · Section 1 of 3")).toHaveAccessibleDescription(/this section only/);
    const first = folders[0].get("0001 - Garden - Chapter One.wav");
    expect(first).toBeDefined();
    expect(folders[0].size).toBe(1);
    fireEvent.click(resume);
    expect(await screen.findByText("Saved 3 sections as WAV files.")).toBeVisible();
    expect(screen.queryByRole("button", {name: /Resume saving/})).toBeNull();
    expect(screen.getByLabelText("Garden · Chapter Three · Section 3 of 3")).toHaveAccessibleDescription(/this section only/);
    expect(picker).toHaveBeenCalledTimes(1);
    expect(folders).toHaveLength(1);
    expect([...folders[0].keys()]).toEqual(["0001 - Garden - Chapter One.wav", "0002 - Garden - Chapter Two.wav", "0003 - Garden - Chapter Three.wav"]);
    expect(folders[0].get("0001 - Garden - Chapter One.wav")).toBe(first);
    expect(stream.close).toHaveBeenCalledTimes(3);
  });

  it("leaves a conflicting file alone and accounts for both folders after an explicit new choice", async () => {
    const { folders, stream, picker } = setupFolder();
    render(<BrowserAudiobook sources={[three]} />);
    await interruptAfter();
    const userFile = new Blob(["existing"]);
    folders[0].set("0002 - Garden - Chapter Two.wav", userFile);
    fireEvent.click(screen.getByRole("button", {name: "Resume saving from section 2"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("already exists");
    expect(stream.write).toHaveBeenCalledTimes(1);
    expect(picker).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", {name: "Choose a new folder"}));
    expect(await screen.findByText("Saved 3 sections as WAV files across 2 folders.")).toBeVisible();
    expect(folders[0].get("0002 - Garden - Chapter Two.wav")).toBe(userFile);
    expect([...folders[1].keys()]).toEqual(["0002 - Garden - Chapter Two.wav", "0003 - Garden - Chapter Three.wav"]);
    expect(screen.getByText("1 section")).toBeVisible();
    expect(screen.getByText("2 sections")).toBeVisible();
    const paths = screen.getAllByText(/^Books \/ StudyPod Garden /);
    expect(paths).toHaveLength(2);
    expect(paths[0].textContent).not.toBe(paths[1].textContent);
  });

  it("lets a book resume with just one section left", async () => {
    const { folders } = setupFolder();
    render(<BrowserAudiobook sources={[three]} />);
    await interruptAfter(2);
    expect(screen.getByRole("status")).toHaveTextContent("Saved 2 sections.");
    fireEvent.click(screen.getByRole("button", {name: "Resume saving from section 3"}));
    expect(await screen.findByText("Saved 3 sections as WAV files.")).toBeVisible();
    expect(folders[0].size).toBe(3);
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
    expect(screen.getByRole("status")).toHaveTextContent("Saved 1 section.");
    expect(folders[0].get("0001 - Garden - Chapter One.wav")?.size).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", {name: "Resume saving from section 2"}));
    expect(await screen.findByText("Saved 2 sections as WAV files.")).toBeVisible();
    expect(stream.close).toHaveBeenCalledTimes(2);
  });

  it("does not continue in a previous book’s folder when titles match", async () => {
    const { folders, picker } = setupFolder();
    render(<BrowserAudiobook sources={[three, {...three, id: "other"}]} />);
    await interruptAfter();
    fireEvent.change(screen.getByRole("combobox", {name: "Book or source"}), {target: {value: "other"}});
    fireEvent.change(screen.getByRole("combobox", {name: "Section 1 of 3"}), {target: {value: "1"}});
    expect(screen.queryByRole("button", {name: /Resume saving/})).toBeNull();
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
    expect(link).toHaveAttribute("download", "0001 - Garden - Chapter One.wav");
    link.addEventListener("click", e => e.preventDefault(), { once: true });
    fireEvent.click(link);
    expect(screen.getByText(/Download requested.*0001 - Garden - Chapter One\.wav/)).toBeVisible();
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
    expect(screen.getByRole("link", { name: "Download WAV" })).toHaveAttribute("download", "0001 - Garden - Chapter One.wav");
    expect(screen.queryByText(/before closing/)).toBeNull();
  });
});
