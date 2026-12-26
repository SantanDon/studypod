import { describe, expect, it } from "vitest";
import { bookSections } from "../bookSections";

describe("book sections", () => {
  it("preserves the introduction, English headings and markdown", () => {
    const chapters = ["First edition", "Preface\nWelcome.", "Chapter I\nStart.", "Part Two\nMore.", "## Closing\nEnd."];
    expect(bookSections(chapters.join("\r\n\r\n"), 6000).map(s => s.text)).toEqual(chapters);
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
