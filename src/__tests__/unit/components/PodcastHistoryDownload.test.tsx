import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { PodcastHistory } from "@/components/notebook/PodcastHistory";
import { EpisodeTransferProgress } from "@/components/notebook/EpisodeTransferProgress";

const mocked = vi.hoisted(() => ({
  loadAudio: vi.fn(), podcasts: [] as unknown[], loadError: null as Error | null, retryHistory: vi.fn(),
}))
vi.mock("@/hooks/usePodcastHistory", () => ({
  usePodcastHistory: () => ({
    podcasts: mocked.podcasts, isLoading: false,
    loadError: mocked.loadError, retryHistory: mocked.retryHistory,
    loadAudio: mocked.loadAudio, deletePodcast: vi.fn(), isDeleting: false,
  }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

describe("saved podcast download", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    mocked.podcasts = [];
    mocked.loadError = null;
    mocked.retryHistory.mockReset();
    mocked.loadAudio.mockReset();
  });

  it("leaves space for creation when empty but still exposes load failures and retry", () => {
    const history = () => <PodcastHistory notebookId="book-1" onPlay={vi.fn()} sources={[]}
      sourcesLoading={false} sourcesFetching={false} sourcesError={null} retrySources={vi.fn()} />;
    const { container, rerender } = render(history());
    expect(container).toBeEmptyDOMElement();
    mocked.loadError = new Error("History unavailable");
    rerender(history());
    expect(screen.getByRole("alert")).toHaveTextContent("History unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Retry loading episodes" }));
    expect(mocked.retryHistory).toHaveBeenCalledOnce();
  });

  it("keeps one player on screen with access to all saved controls", () => {
    mocked.podcasts = [{ id: "episode-1", notebook_id: "book-1", title: "Intro", created_at: "2026-11-01T10:00:00Z", duration: 5, source_ids: [] }];
    render(<PodcastHistory notebookId="book-1" onPlay={vi.fn()} sources={[]} sourcesLoading={false} sourcesFetching={false} sourcesError={null} retrySources={vi.fn()} currentPodcastId="episode-1" currentAudioUrl="blob:episode" />);
    expect(screen.queryByTestId("saved-episode")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Saved episodes (1) and sources", expanded: false }));
    expect(screen.getByTestId("saved-episode")).toHaveTextContent("0:05");
    expect(screen.getByRole("button", { name: "Prepare download for Intro" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide saved episodes", expanded: true }));
    expect(screen.queryByTestId("saved-episode")).toBeNull();
  });

  it("keeps the newest controls visible and expands older recordings on request", () => {
    mocked.podcasts = ["Latest", "Earlier"].map((title, i) => ({
      id: "episode-" + i, notebook_id: "book-1", title,
      created_at: "2026-11-01T10:00:00Z", duration: 60, source_ids: [],
    }));
    render(<PodcastHistory notebookId="book-1" onPlay={vi.fn()} sources={[]} sourcesLoading={false}
      sourcesFetching={false} sourcesError={null} retrySources={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Prepare download for Latest" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Play Earlier" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all 2 episodes", expanded: false }));
    expect(screen.getByRole("button", { name: "Play Earlier" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show latest only", expanded: true }));
    expect(screen.queryByRole("button", { name: "Play Earlier" })).toBeNull();
  });

  function previewMedia() {
    vi.spyOn(URL, "createObjectURL").mockReturnValueOnce("blob:prefix").mockReturnValue("blob:full");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
      Object.defineProperty(this, "paused", { configurable: true, value: false });
      this.dispatchEvent(new Event("play"));
      return Promise.resolve();
    });
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
      Object.defineProperty(this, "paused", { configurable: true, value: true });
      this.dispatchEvent(new Event("pause"));
    });
    return { play, pause, revoke };
  }

  it("keeps a dashboard selection silent until Play beginning and releases the audio on unmount", () => {
    const { play, pause, revoke } = previewMedia();
    const beginning = { blob: new Blob(["prefix"]), seconds: 43, playRequested: false, started: {current:false}, element: {current:null} };
    const view = render(<EpisodeTransferProgress transfer={{episodeId:"episode-1", purpose:"listen", received:2, total:50, beginning}} cancel={vi.fn()} />);
    expect(play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Play beginning · 0:43" }));
    expect(play).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", {name:"Pause · 0:43"})).toBeVisible();
    view.unmount();
    expect(pause).toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledWith("blob:prefix");
  });

  it.each([true, false])("starts the beginning after Play and hands off playing=%s at the same position", async playing => {
    const { play, revoke } = previewMedia();
    mocked.podcasts = [{ id:"ep1", title:"Intro", created_at:"2026-11-01T10:00:00Z", duration:60, source_ids:[] }];
    let finish!: (blob: Blob) => void;
    mocked.loadAudio.mockImplementationOnce((_, options) => {
      options.onBeginning(new Blob(["prefix"]), 43);
      options.onProgress(2, 50);
      return new Promise<Blob>(resolve => { finish = resolve; });
    });
    const onPlay = vi.fn();
    const { container } = render(<PodcastHistory notebookId="book-1" onPlay={onPlay} sources={[]} sourcesLoading={false}
      sourcesFetching={false} sourcesError={null} retrySources={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", {name:"Play Intro"}));
    expect(play).toHaveBeenCalledOnce();
    expect(onPlay).not.toHaveBeenCalled();
    const audio = container.querySelector("audio")!;
    audio.currentTime = playing ? 7.25 : 0;
    if (!playing) fireEvent.click(screen.getByRole("button", {name:"Pause · 0:43"}));
    await act(async () => finish(new Blob(["full"])));
    expect(onPlay).toHaveBeenCalledWith("blob:full", "Intro", "ep1", {
      currentTime:playing ? 7.25 : 0, playing, playbackRate:1, volume:1,
    });
    expect(revoke).toHaveBeenCalledWith("blob:prefix");
    expect(audio.paused).toBe(true);
    expect(container.querySelector("audio")).toBeNull();
  });

  it("shows real progress and ignores a cancelled play that resolves during a download", async () => {
    mocked.podcasts = [{
      id: "episode-1", notebook_id: "book-1", title: "Field notes",
      created_at: "2026-11-01T10:00:00Z", duration: 60, source_ids: [],
    }];
    let finish!: (blob: Blob) => void;
    mocked.loadAudio.mockImplementationOnce((_, options) => {
      options.onProgress(5, 20);
      return new Promise<Blob>(resolve => { finish = resolve; });
    }).mockImplementationOnce((_, options) => {
      options.onProgress(7, 10);
      return new Promise<Blob>(() => {});
    });
    const play = vi.fn();
    const { unmount } = render(<PodcastHistory notebookId="book-1" onPlay={play} sources={[]} sourcesLoading={false}
      sourcesFetching={false} sourcesError={null} retrySources={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Play Field notes" }));
    expect(screen.getByRole("progressbar", { name: "Opening saved episode" })).toHaveValue(5);
    expect(screen.getByText("25%")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocked.loadAudio.mock.calls[0][1].signal.aborted).toBe(true);
    expect(screen.queryByRole("progressbar")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Prepare download for Field notes" }));
    expect(mocked.loadAudio.mock.calls[1][1].onBeginning).toBeUndefined();
    await act(async () => finish(new Blob(["ignored"])));
    expect(play).not.toHaveBeenCalled();
    expect(screen.getByRole("progressbar", { name: "Preparing download" })).toHaveValue(7);
    unmount();
    expect(mocked.loadAudio.mock.calls[1][1].signal.aborted).toBe(true);
  });

  it("prepares audio first and starts the download only on a fresh follow-up click", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocked.podcasts = [{
      id: "episode-1", notebook_id: "book-1", title: "Guided source discussion",
      created_at: "2026-11-01T10:00:00Z", duration: 60, source_ids: [],
    }];
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:saved-episode");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    let filename: string | undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      filename = this.download;
    });

    let resolveLoad!: (blob: Blob) => void;
    const pendingLoad = new Promise<Blob>((resolve) => { resolveLoad = resolve; });
    mocked.loadAudio.mockReturnValue(pendingLoad);
    render(<PodcastHistory notebookId="book-1" onPlay={vi.fn()} sources={[]} sourcesLoading={false} sourcesError={null} sourcesFetching={false} retrySources={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Prepare download for Guided source discussion" }));

    expect(mocked.loadAudio).toHaveBeenCalledTimes(1);
    expect(click).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Preparing download for Guided source discussion" })).toBeDisabled();

    resolveLoad(new Blob(["RIFF"], { type: "audio/wav" }));
    const downloadButton = await screen.findByRole("button", { name: "Download file for Guided source discussion" });
    expect(screen.getByRole("status").textContent).toContain("Audio ready");
    expect(click).not.toHaveBeenCalled();

    fireEvent.click(downloadButton);

    expect(filename).toBe("guided_source_discussion.wav");
    expect(mocked.loadAudio).toHaveBeenCalledTimes(1);
    fireEvent.click(downloadButton);
    expect(click).toHaveBeenCalledTimes(2);
    expect(mocked.loadAudio).toHaveBeenCalledTimes(1);
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(revoke).toHaveBeenCalledWith("blob:saved-episode");
    vi.useRealTimers();
  });
});
