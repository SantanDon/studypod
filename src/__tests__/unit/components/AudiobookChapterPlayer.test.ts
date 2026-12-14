import { describe, expect, it, vi } from "vitest";
import { sectionPlaybackStatus, playbackChapterLabels, assignAudiobookAudioNode, audiobookBufferingStatus, audiobookStatusLabel, ownsAudiobookReadingContext, resolveChapterResumePosition, resolveListeningQuestionPosition } from "@/components/notebook/AudiobookChapterPlayer";

describe("audiobook chapter status and resume", () => {
  it("keeps callback ref detach and attach bookkeeping from stopping playback", () => {
    const pause = vi.fn();
    const removeAttribute = vi.fn();
    const load = vi.fn();
    const audio = { pause, removeAttribute, load } as unknown as HTMLAudioElement;
    const ref: { current: HTMLAudioElement | null } = { current: audio };

    assignAudiobookAudioNode(ref, null);
    assignAudiobookAudioNode(ref, audio);

    expect(ref.current).toBe(audio);
    expect(pause).not.toHaveBeenCalled();
    expect(removeAttribute).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it("shows buffering while media is not yet playable and leaves real errors visible", () => {
    expect(audiobookBufferingStatus(true, null)).toMatch(/buffering/i);
    expect(audiobookBufferingStatus(true, "The selected chapter could not be played.")).toBeNull();
    expect(audiobookBufferingStatus(false, null)).toBeNull();
  });

  it("distinguishes partial audio from a fully ready audiobook", () => {
    expect(audiobookStatusLabel("completed", 1, 13)).toBe("Audio available · 1 of 13 chapters ready");
    expect(audiobookStatusLabel("completed", 13, 13)).toBe("All 13 chapters are ready");
    expect(audiobookStatusLabel("completed", 0, 13)).toBe("No audio available yet");
  });

  it("restores the active chapter position when its audio source reloads, including zero", () => {
    expect(resolveChapterResumePosition({ selectedChapterId: "ch-1", savedChapterId: "ch-1", savedPosition: 74, activeChapterId: "ch-1", activePosition: 0 })).toBe(0);
    expect(resolveChapterResumePosition({ selectedChapterId: "ch-1", savedChapterId: "ch-1", savedPosition: 74, activeChapterId: "ch-1", activePosition: 92 })).toBe(92);
  });

  it("uses saved progress only for the selected chapter and starts other chapters at zero", () => {
    expect(resolveChapterResumePosition({ selectedChapterId: "ch-1", savedChapterId: "ch-1", savedPosition: 74, activeChapterId: null, activePosition: null })).toBe(74);
    expect(resolveChapterResumePosition({ selectedChapterId: "ch-2", savedChapterId: "ch-1", savedPosition: 74, activeChapterId: null, activePosition: null })).toBe(0);
  });

  it("prefers a finite live media position, including zero, over stale state", () => {
    expect(resolveListeningQuestionPosition(34.82069, 34.82069, 0)).toBe(34.82069);
    expect(resolveListeningQuestionPosition(0, 34.82069, 34.82069)).toBe(0);
    expect(resolveListeningQuestionPosition(0, 0, 0)).toBe(0);
    expect(resolveListeningQuestionPosition(null, 34.82069, 0)).toBe(34.82069);
    expect(resolveListeningQuestionPosition(undefined, Number.NaN, 34.82069)).toBe(34.82069);
  });

  it("clears stale reading context only when this player still owns it", () => {
    const owner = { audiobookId: "render-a", sourceId: "source-a" };
    expect(ownsAudiobookReadingContext(owner, owner)).toBe(true);
    expect(ownsAudiobookReadingContext({ audiobookId: "render-b", sourceId: "source-a" }, owner)).toBe(false);
    expect(ownsAudiobookReadingContext({ audiobookId: "render-a", sourceId: "source-b" }, owner)).toBe(false);
    expect(ownsAudiobookReadingContext(null, owner)).toBe(false);
  });

});

it("numbers repeated titles by original book position, including non-spoken headings", () => {
  const labels = playbackChapterLabels([
    { id: "intro", title: "Introduction", narratable: false },
    { id: "a", title: "The Plague", narratable: true },
    { id: "b", title: "The Plague", narratable: true },
  ]);
  expect([...labels]).toEqual([["intro", "Section 1 · Introduction"], ["a", "Section 2 · The Plague"], ["b", "Section 3 · The Plague"]]);
});

it("uses source word counts to distinguish repeated headings without renaming unique ones", () => {
  const labels = playbackChapterLabels([
    { id: "a", title: "Title", narratable: true, wordCount: 1 },
    { id: "b", title: "Title", narratable: true, wordCount: 40 },
    { id: "c", title: "Introduction", narratable: true, wordCount: 100 },
  ]);
  expect([...labels.values()]).toEqual(["Section 1 · Title (1 word)", "Section 2 · Title (40 words)", "Section 3 · Introduction"]);
});

it("distinguishes a replay from completed audio and ignores stale progress for unavailable sections", () => {
  const chapter = { audioUrl: "/track", status: "completed" } as const;
  expect(sectionPlaybackStatus(chapter, true, true, false)).toBe("Playing");
  expect(sectionPlaybackStatus(chapter, false, true, false)).toBe("Finished");
  expect(sectionPlaybackStatus(chapter, false, false, false)).toBe("Ready");
  expect(sectionPlaybackStatus({ audioUrl: null, status: "failed" }, false, true, false)).toBe("Generation failed");
});

it("shows a paused replay ahead of earlier completion and never marks missing audio paused", () => {
  const track = { audioUrl: "/track", status: "completed" } as const;
  expect(sectionPlaybackStatus(track, false, true, false, true)).toBe("Paused");
  expect(sectionPlaybackStatus(track, true, false, false, true)).toBe("Playing");
  expect(sectionPlaybackStatus({ ...track, audioUrl: null }, false, true, false, true)).toBe("Not recorded");
});
