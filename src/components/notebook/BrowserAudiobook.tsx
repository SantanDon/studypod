import { useEffect, useId, useMemo, useRef, useState } from "react";
import { BookOpen, Download, FolderDown, Headphones, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Source } from "@/hooks/useSources";
import { isSourceUsableForGroundedWork } from "@/lib/sources/sourceProcessing";
import { bookSections, narrationText } from "@/lib/audio/bookSections";
import { MAX_CHAPTER_CHARS, generateBrowserChapter } from "@/lib/tts/browserChapter";
import { SavedAudiobook } from "./SavedAudiobook";

const maxChars = 2_000_000;
const selectStyle = "block min-h-11 w-full min-w-0 max-w-full truncate rounded-xl border border-input bg-background px-3 text-base font-normal text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:text-sm";

type SavedFolder = { path: string; count: number };
type SaveSession = {
  bookId: string;
  title: string;
  sections: ReturnType<typeof bookSections>;
  next: number;
  folder?: FileSystemDirectoryHandle;
  locations: SavedFolder[];
};

function savedCount(locations: SavedFolder[]) {
  const count = locations.reduce((sum, item) => sum + item.count, 0);
  return count + (count === 1 ? " section" : " sections");
}

function canRead(text: string) {
  return text.length <= maxChars && text.trim().length > 0 && !text.includes("\0") && !text.includes("\uFFFD");
}

async function saveSection(folder: FileSystemDirectoryHandle, name: string, blob: Blob, signal: AbortSignal) {
  // create:true also opens existing files. Refuse even an empty file left by another writer.
  const conflict = new Error(name + " already exists. Choose a new folder to keep both files.");
  try {
    await folder.getFileHandle(name);
    throw conflict;
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
  }
  signal.throwIfAborted();
  const file = await folder.getFileHandle(name, { create: true });
  const initial = await file.getFile();
  if (initial.size) throw conflict;
  const stream = await file.createWritable();
  try {
    signal.throwIfAborted();
    await stream.write(blob);
    const current = await file.getFile();
    if (current.size || current.lastModified !== initial.lastModified) throw conflict;
    signal.throwIfAborted();
    await stream.close();
  } catch (error) {
    await stream.abort().catch((): void => {});
    throw error;
  }
}

export function BrowserAudiobook({ sources, listenerScope }: { sources: Source[]; listenerScope?: string }) {
  const directoryPicker = (window as Window & {
    showDirectoryPicker?: (opts: {mode: "readwrite"}) => Promise<FileSystemDirectoryHandle>;
  }).showDirectoryPicker;
  const items = useMemo(() => sources.filter(source =>
    ["pdf", "ebook", "doc", "text", "copied-text", "website"].includes(source.type) &&
    isSourceUsableForGroundedWork(source) && source.processing_status !== "degraded" &&
    canRead(source.content || "")
  ), [sources]);
  const [listening, setListening] = useState(false);
  const [local, setLocal] = useState<{id: string; title: string; content: string}>();
  const [selected, setSelected] = useState("");
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [audio, setAudio] = useState<{url: string; title: string; name: string; savedIn?: SavedFolder[]}>();
  // Never persist directory handles, book text or generation progress outside this panel.
  const [session, setSession] = useState<SaveSession>();
  const [downloadRequested, setDownloadRequested] = useState(false);
  const playbackHint = useId();
  const input = useRef<HTMLInputElement>(null);
  const recording = useRef<HTMLAudioElement>(null);
  const playlist = useRef<HTMLAudioElement>(null);
  const active = useRef<AbortController>();
  const choices = local ? [local, ...items] : items;
  const book = choices.find(item => item.id === selected) || choices[0];
  const sections = useMemo(() => bookSections(book?.content || "", MAX_CHAPTER_CHARS), [book?.content]);
  const position = Math.min(index, sections.length - 1);
  const section = sections[position];
  const resume = session && session.bookId === book?.id && session.title === book.title &&
    session.sections === sections && session.next === position ? session : undefined;
  const canResume = !busy && !!resume?.folder && !!directoryPicker;

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => () => { if (audio) URL.revokeObjectURL(audio.url); }, [audio]);
  function choose(id: string) {
    setSession(undefined);
    setSelected(id);
    setIndex(0);
    setError("");
    setStatus("");
  }
  async function run(task: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await task(controller.signal);
    } catch (failure) {
      if (controller.signal.aborted || (failure instanceof Error && failure.name === "AbortError")) {
        setStatus("Stopped.");
      } else {
        setStatus("");
        setError(failure instanceof Error ? failure.message : "Try again with a smaller file.");
      }
    } finally {
      active.current = undefined;
      setBusy(false);
    }
  }

  function open(file: File) {
    return run(async signal => {
      if (file.size > 20 * 1024 * 1024 || !/\.(pdf|md|txt)$/iu.test(file.name)) throw new Error("Choose a PDF, TXT or Markdown file up to 20 MB.");
      setStatus("Opening your book…");
      let content: string;
      if (/\.pdf$/iu.test(file.name)) {
        const { enhancedPDFExtraction } = await import("@/lib/extraction/pdfExtractor");
        signal.throwIfAborted();
        let review = false;
        const result = await enhancedPDFExtraction(file, {
          signal,
          onScan: (page, total) => setStatus("Reading page " + page + " of " + total),
          onPage: (_, needsReview) => { if (needsReview) review = true; },
        });
        signal.throwIfAborted();
        if (!result.success || review || result.metadata.extractedPages !== result.metadata.totalPages) {
          throw new Error("Some pages couldn't be read reliably. Open a text copy or review the PDF in Sources first.");
        }
        content = result.content;
      } else content = await file.text();
      signal.throwIfAborted();
      if (!canRead(content)) throw new Error("Choose readable text up to 2 million characters. For longer books, open one volume at a time.");
      const id = crypto.randomUUID();
      setLocal({id, title: file.name, content});
      choose(id);
    });
  }

  function generate(all: boolean) {
    return run(async signal => {
      const title = book.title.replace(/\.(txt|pdf|md)$/iu, "");
      const stem = Array.from(title.replace(/[^\p{L}\p{N} -]/gu, "").trim()).slice(0, 36).join("").trim() || "Book";
      let folder = all ? resume?.folder : undefined;
      let locations = resume?.locations || [];
      let newPath: string | undefined;
      if (all) {
        if (!directoryPicker) throw new Error("Save one section at a time in this browser.");
        if (!folder) {
          const directory = await directoryPicker.call(window, {mode: "readwrite"});
          signal.throwIfAborted();
          folder = await directory.getDirectoryHandle("StudyPod " + stem + " " + crypto.randomUUID(), {create: true});
          newPath = [directory.name, folder.name].filter(Boolean).join(" / ");
        }
      }
      const end = all ? sections.length : position + 1;
      for (let i = position; i < end; i++) {
        signal.throwIfAborted();
        const heading = sections[i].heading;
        const label = (heading ? heading + " · " : "") + "Section " + (i + 1) + " of " + sections.length;
        const suffix = Array.from((heading || "").replace(/[^\p{L}\p{N} -]/gu, " ").replace(/\s+/gu, " ")).slice(0, 22).join("").trim();
        const name = String(i + 1).padStart(4, "0") + " - " + stem + (suffix ? " - " + suffix : "") + ".wav";
        let announced = -1;
        const blob = await generateBrowserChapter(narrationText(sections[i].text), {
          signal,
          onVoiceProgress: (message, percent) => {
            // Avoid announcing every megabyte to screen readers.
            const step = Math.floor(percent / 5);
            if (signal.aborted || !percent || step === announced) return;
            announced = step;
            setStatus(percent >= 90 ? label + " · Starting narration…" : message);
          },
          onProgress: (done, total) => setStatus(label + " · " + (done ? Math.round(100 * done / total) + "%" : "Preparing voice…")),
        });
        signal.throwIfAborted();
        if (folder) {
          try {
            await saveSection(folder, name, blob, signal);
          } catch (failure) {
            if (!signal.aborted) setSession({bookId: book.id, title: book.title, sections, next: i, locations});
            throw failure;
          }
          // A successful close counts even if Cancel was pressed while it was in flight.
          locations = newPath ? [...locations, {path: newPath, count: 1}] :
            locations.map((entry, n) => n === locations.length - 1 ? {...entry, count: entry.count + 1} : entry);
          newPath = undefined;
          setSession(i + 1 < end ? {bookId: book.id, title: book.title, sections, next: i + 1, folder, locations} : undefined);
        }
        setIndex(Math.min(i + 1, end - 1));
        setDownloadRequested(false);
        setAudio({url: URL.createObjectURL(blob), title: title + " · " + label, name, savedIn: folder ? locations : undefined});
      }
      const destination = locations.length > 1 ? " across " + locations.length + " folders" : "";
      setStatus(folder ? "Saved " + savedCount(locations) + " as WAV files" + destination + "." : "Ready to play or download.");
    });
  }

  const progress = <p role="status" className="rounded-xl bg-primary/10 px-3 py-2 text-sm font-medium [overflow-wrap:anywhere] empty:hidden">
    {status && <span>{status}</span>}
    {canResume && <> Saved {savedCount(resume.locations)}. The rest will go in the same folder.</>}
  </p>;

  return <section data-testid="audiobook-local-beta" className="mx-auto min-w-0 max-w-xl space-y-4">
    <input type="file" ref={input} hidden accept=".pdf,.txt,.md" aria-label="Choose a book file" onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file) void open(file);
    }} />
    <div hidden={listening} className="space-y-4">
    <div className="space-y-4 rounded-2xl border bg-card p-4">
      {canResume && <div className="space-y-2">
        {progress}
        <Button autoFocus={status === "Stopped."} className="h-auto min-h-11 w-full whitespace-normal rounded-xl" onClick={() => void generate(true)}>
          <FolderDown aria-hidden className="size-4" /> Resume saving from section {position + 1}
        </Button>
      </div>}
      <div className="flex items-center gap-3">
        <BookOpen aria-hidden className="size-5 shrink-0 text-primary" />
        <h3 className="text-base font-semibold">{book ? "Choose what to read" : "Open a book"}</h3>
      </div>
      {book && <label className="block space-y-2 text-sm font-medium">
        <span>Book or source</span>
        <select className={selectStyle} disabled={busy} value={book.id} onChange={e => choose(e.target.value)}>
          {choices.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label>}
      <div>
        <Button className="min-h-11 w-full gap-2 rounded-xl" variant={book ? "outline" : "default"} disabled={busy} onClick={() => input.current?.click()}>
          <Plus aria-hidden className="size-4" /> Open a file
        </Button>
        <p className="mt-2 text-xs leading-5 text-muted-foreground">PDF, TXT or Markdown up to 20 MB. Files opened here stay on this device.</p>
      </div>
      {section && <>
        <label className="block space-y-2 text-sm font-medium">
          <span>Section {position + 1} of {sections.length}</span>
          {sections.length > 1 && <select className={selectStyle} disabled={busy} value={position} onChange={e => {setIndex(Number(e.target.value)); setStatus(""); setError("");}}>
            {sections.map((item, i) => <option key={i} value={i}>{i + 1}. {item.label}</option>)}
          </select>}
        </label>
        <div tabIndex={0} role="region" aria-label="Text to narrate" className="max-h-40 overflow-y-auto whitespace-pre-line rounded-xl bg-muted/60 p-3 font-serif text-base leading-7 [overflow-wrap:anywhere]">{section.text}</div>
      </>}
      {(!audio || busy) && <p className="text-sm leading-5 text-muted-foreground">
        {!audio && "The first English voice download is about 93 MB. "}Keep this panel open during narration.
      </p>}
      {!canResume && progress}
      {!busy && resume && !resume.folder && resume.locations.length > 0 && <p className="text-sm leading-5">
        Saved {savedCount(resume.locations)}. Continue from section {position + 1} in a new folder.
      </p>}
      {busy ? <Button autoFocus={!!resume?.folder} className="min-h-11 w-full gap-2" variant="outline" onClick={() => active.current?.abort()}><Loader2 aria-hidden className="size-4 animate-spin" /> Cancel</Button> :
        section && <div className="space-y-2">
          <Button variant={resume ? "outline" : "default"} className="min-h-11 w-full gap-2 rounded-xl" onClick={() => void generate(false)}><Headphones aria-hidden className="size-4" /> Narrate section</Button>
          {!canResume && directoryPicker && (sections.length - position > 1 || resume) && <Button variant={resume ? "default" : "outline"} className="min-h-11 w-full gap-2 whitespace-normal rounded-xl" onClick={() => void generate(true)}>
            <FolderDown aria-hidden className="size-4 shrink-0" /> {resume ? "Choose a new folder" :
              position === 0 ? "Save whole book to folder" : "Save from here to end"}
          </Button>}
        </div>}
    </div>
    {error && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{error}</p>}
    {audio && <div className="space-y-3 rounded-2xl border bg-card p-4">
      <p className="text-sm font-medium [overflow-wrap:anywhere]">{audio.title}
        {audio.savedIn && <span id={playbackHint} className="block font-normal text-muted-foreground">The player and download are for this section only.</span>}
      </p>
      <audio ref={recording} onPlay={() => playlist.current?.pause()} className="w-full min-w-0" aria-label={audio.title} aria-describedby={audio.savedIn ? playbackHint : undefined} key={audio.url} controls src={audio.url} />
      <Button asChild variant="outline" className="min-h-11 w-full gap-2 rounded-xl"><a href={audio.url} download={audio.name} aria-describedby={audio.savedIn ? playbackHint : undefined} onClick={() => setDownloadRequested(true)}><Download aria-hidden className="size-4" /> Download WAV</a></Button>
      <div className="space-y-1 text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]">
        {audio.savedIn && <details key={audio.savedIn.length} open={audio.savedIn.length > 1}>
          <summary className="min-h-11 cursor-pointer rounded-lg py-3 font-medium text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
            {audio.savedIn.length > 1 ? "Saved folder locations" : "Saved folder location"}
          </summary>
          {audio.savedIn.map(entry => <div key={entry.path} className="mb-2 rounded-lg bg-muted p-2 text-foreground">
            <span className="font-medium">{savedCount([entry])}</span>
            <p className="select-all">{entry.path}</p>
          </div>)}
        </details>}
        <p aria-live="polite" className="empty:hidden">
          {downloadRequested ? "Download requested. Check your browser’s downloads for " + audio.name + "."
            : !audio.savedIn && "Download this WAV before closing the panel or making another recording."}
        </p>
      </div>
    </div>}
    </div>
    <SavedAudiobook disabled={busy} onOpenChange={setListening} key={JSON.stringify([book?.id, listenerScope])} listenerScope={listenerScope} player={playlist} onPlay={() => recording.current?.pause()} />
  </section>;
}
