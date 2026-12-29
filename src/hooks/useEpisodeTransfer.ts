import { useCallback, useEffect, useRef, useState } from "react";

export type BeginningResume = Pick<HTMLAudioElement, "currentTime" | "playbackRate" | "volume"> & { playing: boolean };

type Transfer = {
  episodeId: string;
  purpose: "listen" | "download";
  received: number;
  total?: number;
  beginning?: {
    blob: Blob;
    seconds: number;
    playRequested: boolean;
    element: { current: HTMLAudioElement | null };
    started: { current: boolean };
  };
};

// Keep a single operation per view. A late response cannot replace a newer selection.
export function useEpisodeTransfer(scope: string) {
  const active = useRef<AbortController | null>(null);
  const [transfer, setTransfer] = useState<Transfer | null>(null);

  const cancel = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setTransfer(null);
  }, []);
  useEffect(() => cancel, [scope, cancel]);

  const start = useCallback((episodeId: string, purpose: Transfer["purpose"], beginningMode?: "play" | "offer") => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const initial = { episodeId, purpose, received: 0 };
    let beginning: Transfer["beginning"];
    setTransfer(initial);
    return {
      signal: controller.signal,
      onBeginning: purpose === "listen" && beginningMode ? (blob: Blob, seconds: number) => {
        if (active.current !== controller || beginning) return;
        const ready: NonNullable<Transfer["beginning"]> = {
          blob, seconds, playRequested: beginningMode === "play",
          element: { current: null }, started: { current: false },
        };
        beginning = ready;
        setTransfer(state => state && { ...state, beginning: ready });
      } : undefined,
      takeBeginning(): BeginningResume | undefined {
        const audio = beginning?.element.current;
        if (active.current !== controller || !audio || audio.error || (audio.paused && !beginning?.started.current)) return;
        const { currentTime, playbackRate, volume } = audio;
        const resume = { currentTime, playbackRate, volume, playing: !audio.paused || audio.ended };
        audio.pause();
        return resume;
      },
      onProgress(received: number, total: number) {
        if (active.current === controller) setTransfer({ ...initial, beginning, received, total });
      },
      finish() {
        if (active.current !== controller) return;
        active.current = null;
        setTransfer(null);
      },
      abort() {
        if (active.current === controller) cancel();
      },
    };
  }, [cancel]);

  return { transfer, start, cancel };
}

export type EpisodeTransferState = Transfer;
