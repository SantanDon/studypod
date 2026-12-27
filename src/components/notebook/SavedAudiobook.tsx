import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { ListMusic, SkipBack, SkipForward, X } from "lucide-react";
import { Button } from "@/components/ui/button";

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const playbackError = "This section couldn’t play. Check the WAV file or choose another section.";

type Props = {
  player: RefObject<HTMLAudioElement>;
  onPlay: () => void;
};

export function SavedAudiobook({ player, onPlay }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const hint = useId();
  const [files, setFiles] = useState<File[]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const [finished, setFinished] = useState(false);
  const track = files[index];
  const last = index === files.length - 1;

  // Keep file handles in the queue. Only the current section gets a media URL.
  useEffect(() => {
    const audio = player.current;
    if (!track || !audio) return;
    const url = URL.createObjectURL(track);
    audio.src = url;
    void audio.play().catch(reason => {
      if (audio.src !== url || reason?.name === "AbortError") return;
      setError(reason?.name === "NotAllowedError" ? "Press Play to start this section." : playbackError);
    });
    return () => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
    };
  }, [player, track]);

  function jump(position: number) {
    setIndex(position);
    setFinished(false);
    setError("");
  }

  return <div className="space-y-2 rounded-2xl border bg-card p-4">
    <input type="file" hidden ref={picker} multiple accept=".wav" aria-label="Choose saved WAV sections" onChange={event => {
      const next = Array.from(event.target.files || []);
      event.target.value = "";
      if (!next.length) return;
      if (next.some(file => !/\.wav$/i.test(file.name) || !file.size)) {
        setError("Choose WAV files only. Leave out any empty files.");
        return;
      }
      setFiles(next.sort((a, b) => byName.compare(a.name, b.name)));
      jump(0);
    }} />
    <div className="flex items-center gap-2">
      <Button ref={choose} type="button" variant="outline" className="h-auto min-h-11 min-w-0 flex-1 whitespace-normal rounded-xl" aria-describedby={hint} onClick={() => picker.current?.click()}>
        <ListMusic aria-hidden /> {track ? "Choose other sections" : "Play saved sections"}
      </Button>
      {track && <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 rounded-xl" aria-label="Close playlist" onClick={() => {
        setFiles([]);
        jump(0);
        choose.current?.focus();
      }}><X aria-hidden /></Button>}
    </div>
    <p id={hint} className="text-xs leading-5 text-muted-foreground">Choose WAV files from one book to play in number order. Files stay on this device.</p>
    {track && <>
      <p role="status" className="text-sm font-medium [overflow-wrap:anywhere]">
        {finished ? "Playlist finished" : "Track " + (index + 1) + " of " + files.length} · {track.name}
      </p>
      <audio ref={player} controls className="w-full min-w-0" aria-label={"Saved section " + track.name}
        onPlay={() => { setFinished(false); setError(""); onPlay(); }}
        onEnded={() => last ? setFinished(true) : jump(index + 1)}
        onError={() => setError(playbackError)} />
      {files.length > 1 && <div className="flex items-center gap-2">
        <Button type="button" aria-label="Previous section" variant="outline" size="icon" className="size-11 shrink-0 rounded-xl" disabled={index === 0} onClick={() => jump(index - 1)}><SkipBack aria-hidden /></Button>
        <select aria-label="Jump to saved section" className="min-h-11 min-w-0 flex-1 truncate rounded-xl border border-input bg-background px-2 text-base focus-visible:ring-2 focus-visible:ring-ring sm:text-sm" value={index} onChange={event => jump(Number(event.target.value))}>
          {files.map((file, i) => <option key={i} value={i}>{file.name}</option>)}
        </select>
        <Button type="button" aria-label="Next section" variant="outline" size="icon" className="size-11 shrink-0 rounded-xl" disabled={last} onClick={() => jump(index + 1)}><SkipForward aria-hidden /></Button>
      </div>}
    </>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>;
}
