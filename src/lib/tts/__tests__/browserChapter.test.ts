// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateBrowserChapter, MAX_CHAPTER_CHARS } from "../browserChapter";
import { encodeSpeechPcmWav } from "../pcmWav";
import { getStreamingTTSGenerator } from "../streamingTTSGenerator";
import { getTTSWorkerManager, type TTSWorkerRequest, type TTSWorkerResponse } from "../ttsWorker";

const requests: TTSWorkerRequest[] = [];
const terminate = vi.fn();
const render = vi.fn<(request: TTSWorkerRequest) => Promise<ArrayBuffer>>();

// Exercise the real shared worker manager, object URLs and WAV assembler, without a model download.
class VoiceWorker {
  onmessage?: (event: { data: TTSWorkerResponse }) => void;
  terminate = terminate;
  async postMessage(request: TTSWorkerRequest) {
    if (request.type === "init") {
      this.onmessage?.({ data: { type: "progress", message: "Downloading voices · 20 MB", percentage: 35 } });
      this.onmessage?.({ data: { type: "ready" } });
    } else if (request.type === "synthesize") {
      requests.push(request);
      const audioData = await render(request);
      this.onmessage?.({ data: { type: "audio", id: request.id, audioData } });
    }
  }
}

function options(controller = new AbortController()) {
  return { signal: controller.signal, onProgress: vi.fn(), onVoiceProgress: vi.fn() };
}

describe("browser chapter narration", () => {
  beforeEach(() => {
    vi.stubGlobal("Worker", VoiceWorker);
    requests.length = 0;
    terminate.mockClear();
    render.mockReset().mockImplementation(() =>
      encodeSpeechPcmWav([Float32Array.of(requests.length === 1 ? 0.5 : -0.5)], 24000),
    );
  });
  afterEach(() => {
    getTTSWorkerManager().terminate();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps complete quoted sentences in order and returns one valid PCM WAV", async () => {
    const first = "“Early light filled the valley " + "and the hills beyond it ".repeat(6).trim() + ".”";
    const last = "The river crossed " + "a field of willows and ".repeat(6) + "a meadow.";
    const opts = options();
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const result = await generateBrowserChapter(first + "\n\n" + last, opts);
    expect(requests.map(part => part.text)).toEqual([first, last]);
    expect(requests.every(part => part.voice === "af_heart" && part.speed === 1)).toBe(true);
    expect(opts.onProgress.mock.calls).toEqual([[0, 2], [1, 2], [2, 2]]);
    expect(opts.onVoiceProgress).toHaveBeenCalledWith("Downloading voices · 20 MB", 35);
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(result.type).toBe("audio/wav");
    const data = new DataView(await result.arrayBuffer());
    const fourCC = (offset: number) => new TextDecoder().decode(new Uint8Array(data.buffer, offset, 4));
    expect([fourCC(0), fourCC(8), fourCC(36)]).toEqual(["RIFF", "WAVE", "data"]);
    expect(data.getUint32(4, true)).toBe(result.size - 8);
    expect(data.getUint16(20, true)).toBe(1);
    expect(data.getUint32(24, true)).toBe(24000);
    expect(data.getUint16(34, true)).toBe(16);
    expect(data.getUint32(40, true)).toBe(result.size - 44);
    expect(data.getInt16(44, true)).toBe(16384);
    expect(data.getInt16(result.size - 2, true)).toBe(-16384);
  });

  it("uses word boundaries through the last character at the chapter limit", async () => {
    const chapter = "word ".repeat(MAX_CHAPTER_CHARS / 5 - 1) + "final";
    await generateBrowserChapter(chapter, options());
    expect(requests.length).toBeGreaterThan(1);
    expect(requests.map(part => part.text).join(" ")).toBe(chapter);
  });

  it("refuses empty, over-limit and unsplittable text before loading the model", async () => {
    await expect(generateBrowserChapter("   ", options())).rejects.toThrow(/text/);
    await expect(generateBrowserChapter("a".repeat(MAX_CHAPTER_CHARS + 1), options())).rejects.toThrow(/shorter/);
    await expect(generateBrowserChapter("a".repeat(600), options())).rejects.toThrow(/word/);
    expect(getTTSWorkerManager().isWorkerReady()).toBe(false);
  });

  it("rejects concurrent chapters and cancels active speech without publishing partial audio", async () => {
    const controller = new AbortController();
    const opts = options(controller);
    render.mockImplementationOnce(async () => {
      controller.abort();
      return new ArrayBuffer(0);
    });
    const pending = generateBrowserChapter("One sentence. ".repeat(30), opts);
    await expect(generateBrowserChapter("Second chapter.", options())).rejects.toThrow(/current audio/);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(terminate).toHaveBeenCalledOnce();
    expect(opts.onProgress.mock.calls).toEqual([[0, 2]]);
    await expect(generateBrowserChapter("Try again.", options())).resolves.toBeInstanceOf(Blob);
  });

  it("rejects an already cancelled request and leaves a running podcast alone", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(generateBrowserChapter("Start.", options(controller))).rejects.toMatchObject({ name: "AbortError" });
    vi.spyOn(getStreamingTTSGenerator(), "isRunning").mockReturnValue(true);
    await expect(generateBrowserChapter("Start.", options())).rejects.toThrow(/current audio/);
    expect(terminate).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it("fails closed on unsupported browsers and invalid worker audio", async () => {
    vi.stubGlobal("Worker", undefined);
    await expect(generateBrowserChapter("Start.", options())).rejects.toThrow(/browser/);
    vi.stubGlobal("Worker", VoiceWorker);
    render.mockResolvedValueOnce(new ArrayBuffer(3));
    await expect(generateBrowserChapter("Start.", options())).rejects.toThrow(/WAV/);
  });
});
