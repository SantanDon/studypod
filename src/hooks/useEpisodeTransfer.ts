import { useCallback, useEffect, useRef, useState } from "react";

type Transfer = {
  episodeId: string;
  purpose: "listen" | "download";
  received: number;
  total?: number;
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

  const start = useCallback((episodeId: string, purpose: Transfer["purpose"]) => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const initial = { episodeId, purpose, received: 0 };
    setTransfer(initial);
    return {
      signal: controller.signal,
      onProgress(received: number, total: number) {
        if (active.current === controller) setTransfer({ ...initial, received, total });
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
