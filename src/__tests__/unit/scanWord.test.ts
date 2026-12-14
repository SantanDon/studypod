import { expect, it } from "vitest";
import { remainingScanWords, scanWordPosition, nextScanWord } from "@/lib/extraction/scanWord";

it("visits repeated suggestions in reading order and wraps after the last", () => {
  const text = "twn harbur twn";
  const words = ["harbur", "twn"];
  expect(nextScanWord(text, words, 0)?.position).toBe(0);
  expect(nextScanWord(text, words, 3)?.position).toBe(4);
  expect(nextScanWord(text, words, 10)?.position).toBe(11);
  expect(nextScanWord(text, words, 14)?.position).toBe(0);
  expect(nextScanWord("town harbour", words, 0)).toBeUndefined();
});

it("selects the next exact word, wrapping past the last match", () => {
  const text = "towns town, downtown town.";
  expect(scanWordPosition(text, "town")).toBe(6);
  expect(scanWordPosition(text, "town", 10)).toBe(21);
  expect(scanWordPosition(text, "town", 25)).toBe(6);
});

it("removes corrected suggestions and handles accents and punctuation literally", () => {
  expect(remainingScanWords("Émile café cafe\u0301 (a+b) town", ["mile", "cafe", "twn", "(a+b)", ""])).toEqual(["(a+b)"]);
});
