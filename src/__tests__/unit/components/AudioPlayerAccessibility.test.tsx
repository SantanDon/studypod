import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AudioPlayer from "@/components/notebook/AudioPlayer";
import { Slider } from "@/components/ui/slider";

const audioState = vi.hoisted(() => ({ loading: false }));
const handlers = vi.hoisted(() => ({
  togglePlayPause: vi.fn(), handleSeek: vi.fn(), handleVolumeChange: vi.fn(),
  handlePlaybackRateChange: vi.fn(), restart: vi.fn(), retryLoad: vi.fn(),
  downloadAudio: vi.fn(), deleteAudio: vi.fn(), formatTime: (time: number) => String(time),
}));

// Exercise the real controls without loading media or invoking a provider.
vi.mock("@/components/notebook/hooks/useAudioPlayer", () => ({
  useAudioPlayer: () => ({
    state: { isPlaying: false, currentTime: 10, duration: 60, volume: 0.5,
      loading: audioState.loading, isDeleting: false, isDownloading: false, audioError: null,
      autoRetryInProgress: false, playbackRate: 1, resumedFrom: 0 },
    refs: { audioRef: { current: null } }, handlers,
  }),
}));

afterEach(() => { cleanup(); audioState.loading = false; vi.clearAllMocks(); });

describe("audio control accessibility", () => {
  it("puts saved audio before page navigation and focuses Play without autoplay", () => {
    const before = document.createElement("button");
    before.textContent = "Page navigation";
    document.body.append(before);
    before.focus();
    const { rerender, unmount } = render(<AudioPlayer audioUrl="/one.wav" title="Cedar" notebookId="n" mediaId="one" />);
    const shortcut = screen.getByRole("link", { name: "Skip to audio: Cedar" });
    expect(before).toHaveFocus();
    expect(shortcut.compareDocumentPosition(before) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(shortcut);
    expect(screen.getByRole("button", { name: "Play" })).toHaveFocus();
    expect(handlers.togglePlayPause).not.toHaveBeenCalled();
    rerender(<AudioPlayer audioUrl="/two.wav" title="Maple" notebookId="n" mediaId="two" />);
    expect(screen.getAllByRole("link", { name: /Skip to audio/ })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Skip to audio: Maple" })).toBeInTheDocument();
    unmount();
    expect(screen.queryByRole("link", { name: /Skip to audio/ })).toBeNull();
    before.remove();
  });

  it("focuses the player while Play is unavailable, without changing playback", () => {
    audioState.loading = true;
    render(<AudioPlayer audioUrl="/waiting.wav" title="Waiting" notebookId="n" mediaId="saved" />);
    fireEvent.click(screen.getByRole("link", { name: "Skip to audio: Waiting" }));
    expect(screen.getByLabelText("Waiting audio player")).toHaveFocus();
    expect(handlers.togglePlayPause).not.toHaveBeenCalled();
  });

  it("does not add a global shortcut for an unsaved voice preview", () => {
    render(<AudioPlayer audioUrl="blob:preview" title="Preview" />);
    expect(screen.queryByRole("link", { name: /Skip to audio/ })).toBeNull();
  });
  it("names the focusable playback thumb and routes keyboard seek to the player", () => {
    const { container } = render(<AudioPlayer audioUrl="/synthetic.wav" title="Cedar conversation" />);
    const seek = screen.getByRole("slider", { name: "Cedar conversation playback position" });
    const volume = screen.getByRole("slider", { name: "Volume" });
    expect([...container.querySelectorAll("[aria-valuetext]")]).toEqual([seek, volume]);
    expect(screen.getAllByLabelText("Cedar conversation playback position")).toEqual([seek]);
    expect(screen.getAllByLabelText("Volume")).toEqual([volume]);
    expect(seek).toHaveAttribute("tabindex", "0");
    expect(seek).toHaveAttribute("aria-valuemin", "0");
    expect(seek).toHaveAttribute("aria-valuenow", "10");
    expect(seek).toHaveAttribute("aria-valuemax", "60");
    expect(seek).toHaveAttribute("aria-valuetext", "10 of 60");
    seek.focus();
    expect(seek).toHaveFocus();
    fireEvent.keyDown(seek, { key: "ArrowRight" });
    expect(handlers.handleSeek).toHaveBeenLastCalledWith([11]);
    fireEvent.keyDown(seek, { key: "End" });
    expect(handlers.handleSeek).toHaveBeenLastCalledWith([60]);
    expect(screen.getByRole("button", { name: "Restart from the beginning" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Play" })).toBeEnabled();
  });

  it("adjusts the volume from its named thumb without seeking", () => {
    render(<AudioPlayer audioUrl="/synthetic.wav" title="Cedar conversation" />);
    const volume = screen.getByRole("slider", { name: "Volume" });
    expect(volume).toHaveAttribute("tabindex", "0");
    expect(volume).toHaveAttribute("aria-valuemin", "0");
    expect(volume).toHaveAttribute("aria-valuenow", "0.5");
    expect(volume).toHaveAttribute("aria-valuemax", "1");
    expect(volume).toHaveAttribute("aria-valuetext", "50%");
    volume.focus();
    expect(volume).toHaveFocus();
    fireEvent.keyDown(volume, { key: "ArrowDown" });
    expect(handlers.handleVolumeChange).toHaveBeenLastCalledWith([0.4]);
    fireEvent.keyDown(volume, { key: "Home" });
    expect(handlers.handleVolumeChange).toHaveBeenLastCalledWith([0]);
    fireEvent.keyDown(volume, { key: "End" });
    expect(handlers.handleVolumeChange).toHaveBeenLastCalledWith([1]);
    expect(handlers.handleSeek).not.toHaveBeenCalled();
  });

  it("offers working playback controls when only browser speech is available", () => {
    render(<AudioPlayer audioUrl="webspeech_fallback" title="Cedar conversation" />);
    expect(screen.getByRole("button", { name: "Play" })).toBeEnabled();
    expect(screen.getByRole("slider", { name: /playback position/ })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    expect(screen.queryByTitle("Playback speed")).toBeNull();
    expect(screen.queryByRole("slider", { name: "Volume" })).toBeNull();
    expect(screen.queryByRole("button", { name: /audio options/ })).toBeNull();
  });

  it("names the icon-only audio options trigger", () => {
    render(<AudioPlayer audioUrl="/synthetic.wav" title="Cedar conversation" />);
    expect(screen.getByRole("button", { name: "Cedar conversation audio options" }))
      .toHaveAttribute("aria-haspopup", "menu");
  });

  it("offers a direct return to voice selection for samples without starting playback", () => {
    const changeVoice = vi.fn();
    render(<AudioPlayer audioUrl="blob:preview" mediaKind="audiobook" title="Part I"
      recordingDetails="Heart · New sample" onChangeVoice={changeVoice} />);
    expect(screen.getByText("Heart · New sample")).toBeVisible();
    expect(screen.getByTitle("Playback speed")).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.click(screen.getByRole("button", { name: "Change voice" }));
    expect(changeVoice).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Play" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Download" })).toBeEnabled();
    expect(screen.getByRole("slider", { name: "Volume" })).toBeEnabled();
  });

  it("preserves visible labels and descriptions on the interactive thumb", () => {
    const { container } = render(<><span id="chapter-label">Chapter position</span>
      <span id="chapter-help">Seek within the current chapter</span>
      <Slider defaultValue={[10]} max={60} aria-label="Fallback position"
        aria-labelledby="chapter-label" aria-describedby="chapter-help" /></>);
    const seek = screen.getByRole("slider", { name: "Chapter position" });
    expect(seek).toHaveAccessibleDescription("Seek within the current chapter");
    expect(seek).toHaveAttribute("aria-label", "Fallback position");
    expect([...container.querySelectorAll("[aria-labelledby], [aria-describedby]")]).toEqual([seek]);
  });
});
