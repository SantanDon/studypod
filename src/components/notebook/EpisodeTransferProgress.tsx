import type { EpisodeTransferState } from "@/hooks/useEpisodeTransfer";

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
      <button type="button" onClick={cancel} className="min-h-11 rounded-md px-2 font-medium text-indigo-800 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 dark:text-indigo-200">
        Cancel
      </button>
    </div>
  );
}
