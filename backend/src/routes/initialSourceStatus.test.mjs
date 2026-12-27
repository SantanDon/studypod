import { expect, test } from "vitest";
import { SOURCE_PROCESSING_STATUSES } from "../../../src/lib/sources/sourceProcessing";
import { initialSourceStatus } from "./initialSourceStatus.js";

const text = { type: "text", content: "Cedar trees are evergreen." };

test("direct text can be read immediately, without an extraction job", () => {
  expect(initialSourceStatus(text)).toBe("completed");
  for (const extra of [{ content: " " }, { content: null }, { url: "https://example.org" },
    { file_path: "book" }, { filePath: "book" }, { type: "pdf" }, { type: "youtube" }]) {
    expect(initialSourceStatus({ ...text, ...extra })).toBe("pending");
  }
});

test("explicit processing stages including pending remain authoritative", () => {
  for (const status of SOURCE_PROCESSING_STATUSES) {
    expect(initialSourceStatus({ ...text, processing_status: status })).toBe(status);
    expect(initialSourceStatus({ ...text, processingStatus: status })).toBe(status);
  }
  for (const invalid of ["unknown", ["pending"], true]) {
    expect(initialSourceStatus({ ...text, processing_status: invalid })).toBeNull();
  }
});
