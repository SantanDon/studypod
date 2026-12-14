import { expect, it } from "vitest";
import { inferTextBookMetadata, inferPdfMetadata, splitTextIntoChapters } from "../services/audiobookBookService.js";

it("keeps long audiobook sections under their printed heading and restarts numbering", () => {
  const body = "A sentence about a town. ".repeat(550).trim();
  const text = ["PART ONE", body, "First ending.", "PART TWO", body, "Second ending."].join("\n");
  const chapters = splitTextIntoChapters(text, "Printer imprint");
  expect(chapters.map(c => c.title)).toEqual([
    "PART ONE", "PART ONE — continued", "PART TWO", "PART TWO — continued",
  ]);
  expect(chapters[1].id).toBe("part-one-section-2");
  expect(chapters.map(c => c.text)).toEqual([body, "First ending.", body, "Second ending."]);
});

it("reads translated title pages without treating a wrapped sentence as a byline", () => {
  const pages = [
    { text: "Louisa Green\nA RIVER JOURNEY\nTranslated from the French by A. Smith" },
    { text: "In the afternoon we went down\nby the river to find our boat." },
  ];
  expect(inferPdfMetadata(pages)).toMatchObject({ title: "A RIVER JOURNEY", author: "Louisa Green" });
  expect(inferPdfMetadata(pages.slice(1), {}, "Journey")).toMatchObject({ title: "Journey", author: "Unknown Author" });
  expect(inferPdfMetadata([{text: "River\nBy María de León"}])).toMatchObject({ title: "River", author: "María de León" });
  expect(inferPdfMetadata(pages, {Title:"Original",Author:"Original Author"})).toMatchObject({title:"Original",author:"Original Author"});
});

it("keeps the translated book identity when only reviewed text is imported", () => {
  const text = "Louisa Green\nA RIVER JOURNEY\nTranslated by A. Smith\nWe walked\nby the river.";
  expect(inferTextBookMetadata(text)).toMatchObject({ title: "A RIVER JOURNEY", author: "Louisa Green" });
  expect(inferTextBookMetadata("Journey\nWe walked\nby the river.").author).toBe("Unknown Author");
});
