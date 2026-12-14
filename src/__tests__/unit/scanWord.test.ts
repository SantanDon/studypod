import { expect, it } from "vitest";
import { remainingScanWords, scanWordPosition } from "@/lib/extraction/scanWord";

it("selects the next exact word, wrapping past the last match", () => {
  const text = "towns town, downtown town.";
  expect(scanWordPosition(text, "town")).toBe(6);
  expect(scanWordPosition(text, "town", 10)).toBe(21);
  expect(scanWordPosition(text, "town", 25)).toBe(6);
});

it("removes corrected suggestions and handles accents and punctuation literally", () => {
  expect(remainingScanWords("Émile café cafe\u0301 (a+b) town", ["mile", "cafe", "twn", "(a+b)", ""])).toEqual(["(a+b)"]);
});
