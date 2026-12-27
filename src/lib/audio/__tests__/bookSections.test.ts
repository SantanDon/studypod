import { describe, expect, it } from "vitest";
import { bookSections, narrationText } from "../bookSections";

describe("book sections", () => {
  it("preserves the introduction, English headings and markdown", () => {
    const chapters = ["First edition", "Preface\nWelcome.", "Chapter I\nStart.", "Part Two\nMore.", "## Closing\nEnd."];
    expect(bookSections(chapters.join("\r\n\r\n"), 6000).map(s => s.text)).toEqual(chapters);
  });

  it("keeps wrapped book references in the paragraph and groups a contents list", () => {
    const intro = "Contents\n BOOK I.\n BOOK II.\n BOOK III.\n\nNotes on\nBook IV, which follow.";
    const first = "BOOK I.\n\nFor my\npart I openly declare this.";
    const chapters = [intro, first, "BOOK II.\nA new beginning.", "BOOK III.\nA final word."];
    const parts = bookSections(chapters.join("\r\n\r\n"), 6000);
    expect(parts.map(s => s.text)).toEqual(chapters);
    expect(parts.slice(1).map(s => s.label)).toEqual(["BOOK I.", "BOOK II.", "BOOK III."]);
  });

  it("accepts titled chapters, numbered parts and markdown", () => {
    const chapters = ["Chapter 1 The Shore", "PART Two: arrival", "Volume IV — return", "## ending"]
      .map(title => title + "\nBody.");
    expect(bookSections(chapters.join("\n"), 6000).map(s => s.text)).toEqual(chapters);
  });

  it("keeps every word and prefers sentence breaks", () => {
    const text = "Chapter 1\n" + "Read the whole sentence. ".repeat(520) + "Last words.";
    const parts = bookSections(text, 6000);
    expect(parts).toHaveLength(3);
    expect(parts.every(part => part.text.length <= 6000 && part.text.endsWith("."))).toBe(true);
    expect(parts.map(part => part.text).join(" ")).toBe(text);
  });

  it("keeps surrogate pairs together and never creates an empty section", () => {
    const text = "A🐚".repeat(150);
    const parts = bookSections(text, 8);
    expect(parts.map(part => part.text).join("")).toBe(text);
    expect(parts.every(part => part.text.length > 0 && !/[\uD800-\uDBFF]$/.test(part.text))).toBe(true);
    expect(bookSections("  ", 10)).toEqual([]);
    expect(() => bookSections("a", 1)).toThrow(RangeError);
  });
});

it("speaks Roman numbers in titles and keeps source text and prose intact", () => {
  const input = " BOOK I.\nBOOK IV. A tale\n## Chapter IX: Truth\nPart X\nVolume XLII\nBook IIII.\nThe book I read.\nPart I openly chose.";
  expect(narrationText(input)).toBe(" BOOK 1.\nBOOK 4. A tale\n## Chapter 9: Truth\nPart 10\nVolume 42\nBook IIII.\nThe book I read.\nPart I openly chose.");
  expect(bookSections(input, 6000)[0].text).toContain("BOOK I.");
});
