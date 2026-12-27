import { describe, expect, it } from "vitest";
import { isReadableText } from "@/lib/ai/ollamaService";
import { validateDocumentContent } from "@/lib/extraction/contentValidator";

describe("book readability", () => {
  it("does not penalize prose for having many pages in one alphabet", async () => {
    const book = Array.from({ length: 18000 }, (_, i) =>
      `Page ${i}. The quick brown fox jumps over the lazy dog near the river.`).join("\n");
    expect(isReadableText(book)).toBe(true);
    const result = await validateDocumentContent(book, "book.txt");
    expect(result.issues.join(" ")).not.toMatch(/low character diversity/i);
  });

  it("still flags a single repeated character and rejects digit noise", async () => {
    const noise = "a".repeat(30000);
    expect(isReadableText(noise)).toBe(false);
    expect(isReadableText("1234567890 1234567890")).toBe(false);
    expect((await validateDocumentContent(noise)).issues.join(" ")).toMatch(/low character diversity/i);
  });
});
