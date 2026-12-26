import React from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AudioPlayer from "@/components/notebook/AudioPlayer";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("does not reload a replacement recording when the old retry fires", () => {
  const view = render(<AudioPlayer audioUrl="blob:first" />);
  const audio = view.container.querySelector("audio")!;
  fireEvent.error(audio);
  view.rerender(<AudioPlayer audioUrl="blob:second" />);
  act(() => vi.advanceTimersByTime(1500));
  expect(audio.load).not.toHaveBeenCalled();
});

it("retries a failed track once and cancels the next retry when playable", () => {
  const view = render(<AudioPlayer audioUrl="blob:first" />);
  const audio = view.container.querySelector("audio")!;
  fireEvent.error(audio);
  fireEvent.error(audio);
  act(() => vi.advanceTimersByTime(1500));
  expect(audio.load).toHaveBeenCalledTimes(1);
  fireEvent.error(audio);
  fireEvent.canPlay(audio);
  act(() => vi.advanceTimersByTime(3000));
  expect(audio.load).toHaveBeenCalledTimes(1);
});

it("checks signed link expiry at failure time", () => {
  const refresh = vi.fn();
  const view = render(<AudioPlayer audioUrl="/saved.wav" notebookId="test" expiresAt={new Date(Date.now() + 5000).toISOString()} onUrlRefresh={refresh} />);
  act(() => vi.advanceTimersByTime(6000));
  fireEvent.error(view.container.querySelector("audio")!);
  expect(refresh).toHaveBeenCalledWith("test");
});

it("plays the requested saved file once and leaves other recordings paused", () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  let request: string | undefined = "blob:episode";
  const takePlayRequest = (url: string) => {
    if (request !== url) return false;
    request = undefined;
    return true;
  };
  const view = render(<AudioPlayer audioUrl="blob:other" takePlayRequest={takePlayRequest} />);
  const audio = view.container.querySelector("audio")!;
  fireEvent.canPlay(audio);
  expect(play).not.toHaveBeenCalled();
  view.rerender(<AudioPlayer audioUrl="blob:episode" takePlayRequest={takePlayRequest} />);
  fireEvent.canPlay(audio);
  fireEvent.canPlay(audio);
  expect(play).toHaveBeenCalledTimes(1);
});
