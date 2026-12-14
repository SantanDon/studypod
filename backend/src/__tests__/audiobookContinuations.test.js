import { expect, it } from "vitest";
import { splitTextIntoChapters } from "../services/audiobookBookService.js";

it("keeps long audiobook sections under their printed heading and restarts numbering", () => {
  const body = "A sentence about a town. ".repeat(550).trim();
  const text = ["PART ONE", body, "First ending.", "PART TWO", body, "Second ending."].join("\n");
  const chapters = splitTextIntoChapters(text, "Printer imprint");
  expect(chapters.map(c => c.title)).toEqual([
    "PART ONE", "PART ONE — Section 2", "PART TWO", "PART TWO — Section 2",
  ]);
  expect(chapters.map(c => c.text)).toEqual([body, "First ending.", body, "Second ending."]);
});
