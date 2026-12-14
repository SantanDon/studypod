import { expect, it } from "vitest";
import { narrationPreview, previewCacheKey, runPreview } from "../services/narrationPreview.js";

it("starts in prose and stops after a complete quoted sentence", () => {
  const quote = "“" + "Some prose ".repeat(14) + "ends here.”";
  expect(narrationPreview("Heading\n\n" + quote + " More text".repeat(60))).toBe(quote);
});

it("ends on a word boundary for unpunctuated scans", () => {
  const result = narrationPreview("chapter ".repeat(180));
  expect(result.length).toBeLessThanOrEqual(180);
  expect(result.endsWith("chapter")).toBe(true);
});

it("keeps short passages and limits unbroken text", () => {
  expect(narrationPreview("Short.")).toBe("Short.");
  expect(narrationPreview("x".repeat(600))).toHaveLength(180);
});

it("separates samples by owner, text and voice even with long names", () => {
  const base = { fileName: "a".repeat(140), sampleText: "hello", voice: "A" };
  const key = previewCacheKey("one", base);
  expect(key).toMatch(/^preview_[a-f0-9]{64}[.]wav$/);
  expect(previewCacheKey("one", { ...base })).toBe(key);
  expect(previewCacheKey("two", base)).not.toBe(key);
  expect(previewCacheKey("one", { ...base, voice: "B" })).not.toBe(key);
  expect(previewCacheKey("one", { ...base, sampleText: "bye" })).not.toBe(key);
  expect(() => previewCacheKey("", base)).toThrow();
});

it("limits concurrent generation per owner and releases on failure", async () => {
  await expect(runPreview("one", async () => {
    expect(await runPreview("one", () => { throw Error("duplicate"); })).toBe(false);
    expect(await runPreview("two", () => {})).toBe(true);
    throw Error("engine unavailable");
  })).rejects.toThrow("engine unavailable");
  expect(await runPreview("one", () => {})).toBe(true);
});
