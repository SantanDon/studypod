import { describe, expect, it } from "vitest";
import { sampleChapter } from "@/lib/audio/sampleChapter";

describe("audiobook sample", () => {
  it("skips the cover and epigraph in a full book", () => {
    const chapters = [12, 214, 12111, 12137].map(charCount => ({ charCount }));
    expect(sampleChapter(chapters)).toBe(chapters[2]);
  });
  it("prefers a short reading over long front matter and unavailable sections", () => {
    const reading = { charCount: 330 };
    expect(sampleChapter([{ sectionKind: "front-matter", charCount: 3000 },
      { narratable: false, charCount: 2000 }, reading])).toBe(reading);
  });
  it("retains legacy and very short books", () => {
    expect(sampleChapter([{}])).toEqual({});
    expect(sampleChapter([{ charCount: 10 }])).toEqual({ charCount: 10 });
    expect(sampleChapter([{ sectionKind: "front-matter" }])).toBeDefined();
  });
  it("skips empty and disabled sections", () => {
    expect(sampleChapter([{ charCount: 0 }, { narratable: false }])).toBeUndefined();
    expect(sampleChapter()).toBeUndefined();
  });
});
