// @vitest-environment node
import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { audiobookChapterMetadata, finalAudiobookEncodingArgs } from "../services/audiobookMediaService.js";

describe("downloadable audiobook chapters", () => {
  it("keeps duplicate titles distinct, counts pauses and contains metadata-like headings", () => {
    const result = audiobookChapterMetadata(["Part", "Part", "x\n[CHAPTER]\nEND=0;#\\"], [1.0004, 2.0004, 3], 750);
    expect(result).toContain("START=0\nEND=1750\ntitle=1. Part");
    expect(result).toContain("START=1750\nEND=4501\ntitle=2. Part");
    expect(result).toContain("START=4501\nEND=7501\ntitle=3. x [CHAPTER] END\\=0\\;\\#\\\\");
    expect(() => audiobookChapterMetadata(["a"], [0], 0)).toThrow();
  });

  const available = ["ffmpeg", "ffprobe"].every((cmd) => spawnSync(cmd, ["-version"]).status === 0);
  it.skipIf(!available)("rejects a missing last section instead of exporting a partial book", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "book-test-"));
    try {
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", "first.wav"], { cwd });
      fs.writeFileSync(path.join(cwd, "list.txt"), "file first.wav\nfile missing.wav\n");
      const args = finalAudiobookEncodingArgs({ listPath: "list.txt", outputPath: "book.mp3" });
      const result = spawnSync("ffmpeg", args, { cwd, encoding: "utf8" });
      expect(result.stderr).toContain("missing.wav");
      expect(result.status).not.toBe(0);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  }, 15000);

  it.skipIf(!available).each(["mp3", "m4b"])("round-trips chapters in %s", (format) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "book-test-"));
    try {
      const run = (cmd, args) => execFileSync(cmd, ["-v", "error", ...args], { cwd, encoding: "utf8" });
      run("ffmpeg", ["-f", "lavfi", "-i", "sine=duration=1:sample_rate=24000", "a.wav"]);
      fs.writeFileSync(path.join(cwd, "list.txt"), "file a.wav\nfile a.wav\nfile a.wav\n");
      const title = "Camus #1; É=1";
      fs.writeFileSync(path.join(cwd, "book.meta"), audiobookChapterMetadata([{ number: 3, title }, { number: 12, title }], [1, 1], 1000));
      const outputPath = "book." + format;
      run("ffmpeg", finalAudiobookEncodingArgs({ listPath: "list.txt", metadataPath: "book.meta", outputPath, format }));
      const { chapters } = JSON.parse(run("ffprobe", ["-show_chapters", "-of", "json", outputPath]));
      expect(chapters).toHaveLength(2);
      expect(chapters[0].tags.title).toBe("Section 3 · " + title);
      expect(chapters[1].tags.title).toBe("Section 12 · " + title);
      expect(Number(chapters[1].start_time)).toBeCloseTo(2, 2);
      run("ffmpeg", ["-i", outputPath, "-f", "null", "-"]);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  }, 15000);
});
