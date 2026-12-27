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

it("labels commentary and dialogue without altering sections or narrated words", () => {
  const intro = "INTRODUCTION AND ANALYSIS.\n\nAn editorial overview.";
  const commentary = "BOOK VIII. A review of the argument.\nSome notes.";
  const bridge = "\n\nPERSONS OF THE DIALOGUE.\n\nSocrates.";
  const dialogue = "BOOK VIII.\nThe actual dialogue.";
  const result = bookSections([intro, commentary + bridge, dialogue].join("\n\n"), 6000);
  expect(result.map(section => section.text)).toEqual([intro, commentary + bridge, dialogue]);
  expect(result[1].label).toBe("Commentary — BOOK VIII");
  expect(result[2].label).toBe("Dialogue — BOOK VIII.");
  expect(narrationText(result[2].text)).toBe("BOOK 8.\nThe actual dialogue.");
});

it("distinguishes commentary from a repeated main-text chapter without claiming a dialogue", () => {
  const result = bookSections("COMMENTARY\n\nOverview.\n\nCHAPTER I. An explanation.\nNotes.\n\nCHAPTER I.\nActual story.", 6000);
  expect(result[1].label).toBe("Commentary — CHAPTER I");
  expect(result[2].label).toBe("Main text — CHAPTER I.");
});

it("does not infer commentary or dialogue from an adjacent contents list", () => {
  const result = bookSections("Contents\nINTRODUCTION AND ANALYSIS.\nPERSONS OF THE DIALOGUE.\nBOOK I.\nBOOK II.\n\nBOOK I.\nActual story.", 6000);
  expect(result.at(-1)?.label).toBe("BOOK I.");
});
