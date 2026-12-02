import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAudioPlayer } from "@/components/notebook/hooks/useAudioPlayer";
import { clearPlaybackCheckpoint } from "@/lib/audio/playbackProgress";

const mediaId = "rate-reopen-test";

function Podcast() {
  const { refs, handlers, state } = useAudioPlayer({ audioUrl: "/episode.wav", mediaId });
  return <>
    <audio ref={refs.audioRef} />
    <button onClick={() => handlers.handlePlaybackRateChange(1.5)}>Faster</button>
    <output>{state.playbackRate}</output>
  </>;
}

afterEach(() => {
  cleanup();
  clearPlaybackCheckpoint(mediaId);
  vi.restoreAllMocks();
});

it.each([0, 1, 16, 57])("remembers podcast speed after reopening at %s seconds", (time) => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const open = () => {
    const view = render(<Podcast />);
    const audio = view.container.querySelector("audio")!;
    Object.defineProperty(audio, "duration", { value: 60 });
    fireEvent.canPlay(audio);
    return { ...view, audio };
  };

  const first = open();
  first.audio.currentTime = time;
  fireEvent.click(first.getByRole("button", { name: "Faster" }));
  first.unmount();
  const reopened = open();
  expect(reopened.audio.playbackRate).toBe(1.5);
  expect(reopened.getByRole("status")).toHaveTextContent("1.5");
  expect(reopened.audio.currentTime).toBe(time === 16 ? 16 : 0);
});
