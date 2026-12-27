import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { openPlaylist, playlistTitle, type Playlist } from "@/lib/audio/savedPlaylist";
import { ListMusic, SkipBack, SkipForward, X } from "lucide-react";
import { Button } from "@/components/ui/button";

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const playbackError = "This section couldn’t play. Check the WAV file or choose another section.";

type Props = {
  listenerScope?: string;
  disabled?: boolean;
  onOpenChange: (open: boolean) => void;
  player: RefObject<HTMLAudioElement>;
  onPlay: () => void;
};

export function SavedAudiobook({ player, onPlay, listenerScope, disabled, onOpenChange }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const hint = useId();
  const request = useRef(0);
  const [playlist, setPlaylist] = useState<Playlist>({ files: [], index: 0, seconds: 0 });
  const { files, index, seconds, key, fingerprint } = playlist;
  const [error, setError] = useState("");
  const [finished, setFinished] = useState(false);
  const title = useMemo(() => playlistTitle(files), [files]);
  const track = files[index];
  const last = index === files.length - 1;

  useEffect(() => {
    onOpenChange(false);
    return () => { request.current++; };
  }, [onOpenChange]);

  // Keep file handles in the queue. Only the current section gets a media URL.
  useEffect(() => {
    const audio = player.current;
    if (!track || !audio) return;
    const url = URL.createObjectURL(track);
    let done = false;
    let lastSaved = -1;
    const remember = () => {
      if (!key || done || audio.ended || audio.error || audio.readyState < 1) return;
      try {
        sessionStorage.setItem(key, JSON.stringify({ fingerprint, index, seconds: audio.currentTime }));
        lastSaved = Math.floor(audio.currentTime);
      } catch { /* Storage may be disabled. Playback still works. */ }
    };
    const update = () => {
      if (Math.abs(Math.floor(audio.currentTime) - lastSaved) >= 5) remember();
    };
    const resume = () => {
      if (seconds > 0 && seconds < audio.duration) audio.currentTime = seconds;
      remember();
    };
    const end = () => {
      done = true;
      if (key && last) {
        try { sessionStorage.removeItem(key); } catch { /* Storage unavailable. */ }
      }
    };
    const replay = () => { done = false; };
    audio.addEventListener("loadedmetadata", resume, { once: true });
    audio.addEventListener("timeupdate", update);
    audio.addEventListener("pause", remember);
    audio.addEventListener("ended", end);
    audio.addEventListener("play", replay);
    window.addEventListener("pagehide", remember);
    audio.src = url;
    void audio.play().catch(reason => {
      if (audio.src !== url || reason?.name === "AbortError") return;
      setError(reason?.name === "NotAllowedError" ? "Press Play to start this section." : playbackError);
    });
    return () => {
      remember();
      audio.removeEventListener("loadedmetadata", resume);
      audio.removeEventListener("timeupdate", update);
      audio.removeEventListener("pause", remember);
      audio.removeEventListener("ended", end);
      audio.removeEventListener("play", replay);
      window.removeEventListener("pagehide", remember);
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
    };
  }, [player, track, seconds, index, key, fingerprint, last]);

  function select(next: Playlist) {
    setPlaylist(next);
    onOpenChange(!!next.files.length);
    setFinished(false);
    setError("");
  }

  function jump(index: number) {
    select({ ...playlist, index, seconds: 0 });
  }

  return <div className="space-y-2 rounded-2xl border bg-card p-4">
    <input type="file" hidden ref={picker} multiple accept=".wav" aria-label="Choose saved WAV sections" onChange={async event => {
      const next = Array.from(event.target.files || []);
      event.target.value = "";
      if (!next.length) return;
      const id = ++request.current;
      if (next.some(file => !/\.wav$/i.test(file.name) || !file.size)) {
        setError("Choose WAV files only. Leave out any empty files.");
        return;
      }
      next.sort((a, b) => byName.compare(a.name, b.name));
      const selected = listenerScope ? await openPlaylist(next, listenerScope) : { files: next, index: 0, seconds: 0 };
      if (id === request.current) select(selected);
    }} />
    {track && <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">Playing from this device</p>
      <h3 className="text-lg font-semibold leading-tight [overflow-wrap:anywhere]">{title || "Saved sections"}</h3>
    </div>}
    <div className="flex items-center gap-2">
      <Button disabled={disabled} ref={choose} type="button" variant="outline" className="h-auto min-h-11 min-w-0 flex-1 whitespace-normal rounded-xl" aria-describedby={hint} onClick={() => picker.current?.click()}>
        <ListMusic aria-hidden /> {track ? "Change files" : "Play saved sections"}
      </Button>
      {track && <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 rounded-xl" aria-label="Close playlist" onClick={() => {
        request.current++;
        select({ files: [], index: 0, seconds: 0 });
        choose.current?.focus();
      }}><X aria-hidden /></Button>}
    </div>
    <p id={hint} className="text-xs leading-5 text-muted-foreground">{key ? "Reselect the same WAV files in this tab to resume." : "Choose WAV files from one book to play in number order."} Files stay on this device.</p>
    {track && <>
      <p role="status" className="text-sm font-medium [overflow-wrap:anywhere]">
        {finished ? "Playlist finished" : "Track " + (index + 1) + " of " + files.length}{!title && " · " + track.name}
      </p>
      <audio ref={player} controls className="w-full min-w-0" aria-label={"Saved section " + track.name}
        onPlay={() => { setFinished(false); setError(""); onPlay(); }}
        onEnded={() => last ? setFinished(true) : jump(index + 1)}
        onError={() => setError(playbackError)} />
      {files.length > 1 && <div className="flex items-center gap-2">
        <Button type="button" aria-label="Previous section" variant="outline" size="icon" className="size-11 shrink-0 rounded-xl" disabled={index === 0} onClick={() => jump(index - 1)}><SkipBack aria-hidden /></Button>
        <select aria-label="Jump to saved section" className="min-h-11 min-w-0 flex-1 truncate rounded-xl border border-input bg-background px-2 text-base focus-visible:ring-2 focus-visible:ring-ring sm:text-sm" value={index} onChange={event => jump(Number(event.target.value))}>
          {files.map((file, i) => <option key={i} value={i}>{title ? file.name.replace(" - " + title, "").replace(/\.wav$/i, "") : file.name}</option>)}
        </select>
        <Button type="button" aria-label="Next section" variant="outline" size="icon" className="size-11 shrink-0 rounded-xl" disabled={last} onClick={() => jump(index + 1)}><SkipForward aria-hidden /></Button>
      </div>}
    </>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>;
}
