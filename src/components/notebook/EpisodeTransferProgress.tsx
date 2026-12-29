import { useEffect, useState } from "react";
import type { EpisodeTransferState } from "@/hooks/useEpisodeTransfer";

function ListenWhileLoading({ beginning }: {
  beginning: NonNullable<EpisodeTransferState["beginning"]>;
}) {
  const [state, setState] = useState<"ready" | "playing" | "ended" | "failed">("ready");
  const { element, blob, seconds, playRequested, started } = beginning;
  useEffect(() => {
    const audio = element.current;
    if (!audio) return;
    const url = URL.createObjectURL(blob);
    audio.src = url;
    setState("ready");
    // Only an explicit Play click requests playback. Deep links stay quiet.
    // Some browsers still need another gesture after the async transfer.
    if (playRequested) void audio.play().catch(() => {});
    return () => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
    };
  }, [element, blob, playRequested]);

  function toggle() {
    const audio = element.current;
    if (!audio) return;
    if (audio.paused) void audio.play().catch(() => {
      if (element.current === audio && audio.error) setState("failed");
    });
    else audio.pause();
  }

  return (
    <>
      <audio hidden preload="none" ref={element} onPlay={() => { started.current = true; setState("playing"); }}
        onPause={() => setState("ready")} onEnded={() => setState("ended")} onError={() => setState("failed")} />
      {state === "ended" ? <span role="status">Waiting for the rest…</span> : state !== "failed" && (
        <button type="button" onClick={toggle}
          className="min-h-11 rounded-lg bg-indigo-700 px-3 font-medium text-white hover:bg-indigo-800 focus-visible:outline focus-visible:outline-2">
          {state === "playing" ? "Pause" : started.current ? "Resume" : "Play beginning"} · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
        </button>
      )}
    </>
  );
}

export function EpisodeTransferProgress({ transfer, cancel }: {
  transfer: EpisodeTransferState;
  cancel: () => void;
}) {
  const { purpose, received, total } = transfer;
  const percent = total ? Math.floor(received / total * 100) : undefined;
  const label = percent === 100 ? "Checking recording" :
    purpose === "listen" ? "Opening saved episode" : "Preparing download";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
      <div className="min-w-0 flex-[1_1_10rem]">
        <div className="flex items-baseline justify-between gap-2 font-medium text-slate-800 dark:text-slate-100">
          <span role="status">{label}</span>
          {percent !== undefined && <span aria-hidden="true" className="tabular-nums">{percent}%</span>}
        </div>
        <progress className="block mt-2 h-2 w-full accent-indigo-600 dark:accent-indigo-400"
          aria-label={label} value={total ? received : undefined} max={total} />
      </div>
      {transfer.beginning && <ListenWhileLoading beginning={transfer.beginning} />}
      <button type="button" onClick={cancel} className="min-h-11 rounded-md px-2 font-medium text-indigo-800 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 dark:text-indigo-200">
        Cancel
      </button>
    </div>
  );
}
