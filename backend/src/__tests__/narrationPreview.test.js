import { expect, it } from "vitest";
import { narrationPreview } from "../services/narrationPreview.js";

it("starts in prose and stops after a complete quoted sentence", () => {
  const quote = "“" + "Some prose ".repeat(14) + "ends here.”";
  expect(narrationPreview("Heading\n\n" + quote + " More text".repeat(60))).toBe(quote);
});

it("ends on a word boundary for unpunctuated scans", () => {
  const result = narrationPreview("chapter ".repeat(180));
  expect(result.length).toBeLessThanOrEqual(360);
  expect(result.endsWith("chapter")).toBe(true);
});

it("keeps short passages and limits unbroken text", () => {
  expect(narrationPreview("Short.")).toBe("Short.");
  expect(narrationPreview("x".repeat(600))).toHaveLength(360);
});
