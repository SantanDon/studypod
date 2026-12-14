import { expect, it } from "vitest";
import { splitTextIntoChapters } from "../services/audiobookBookService.js";

it.each([
  ["Chapter 1", ["chapter-1", "chapter-1-2", "chapter-1-3"]],
  ["Chapter 1-2", ["chapter-1-2", "chapter-1", "chapter-1-3"]],
])("keeps repeated chapters separately selectable after %s", (title, ids) => {
  const text = "Opening passage.\n\nChapter 1\n\nFirst passage.\n\nChapter 1\n\nSecond passage.";
  const sections = splitTextIntoChapters(text, title);
  expect(sections.map((section) => section.id)).toEqual(ids);
  expect(sections.map((section) => section.title)).toEqual([title, "Chapter 1", "Chapter 1"]);
  expect(sections.map((section) => section.text)).toEqual(["Opening passage.", "First passage.", "Second passage."]);
  expect(splitTextIntoChapters(text, title)).toEqual(sections);
});
