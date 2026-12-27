import { beforeEach, it, expect, vi } from "vitest";
import { generatePodcastScript } from "@/lib/podcastGenerator";
import { locateSourceQuote } from "@/lib/audio/podcastSourceQa";
import { chatCompletion } from "@/lib/ai/ollamaService";
vi.mock("@/lib/ai/ollamaService",()=>({chatCompletion:vi.fn()}));
vi.mock("@/config/ollamaModels",()=>({getModelForTask:()=>"mock-model"}));
beforeEach(()=>{vi.clearAllMocks();});
it('locates wrapped quotations and declines to highlight changed text', () => {
  const content = 'Title\n\nA new paragraph.\r\nCedar roots\n  reach water.\n\nFinal line.';
  expect(locateSourceQuote(content, 'Cedar roots reach water.')).toEqual({chunk_lines_from: 4, chunk_lines_to: 5});
  expect(locateSourceQuote(content, 'Final line.')).toEqual({chunk_lines_from: 7, chunk_lines_to: 7});
  expect(locateSourceQuote(content, 'Cedar roots never reach water.')).toBeUndefined();
  expect(locateSourceQuote(content, '')).toBeUndefined();
});
it('creates source questions locally and quotes the evidence with all qualifications', async () => {
  const a = 'The cedar trees retained moisture because their roots reached the water table.';
  const b = 'The cedar trees wilted only when the water table dropped.';
  const c = 'The next trial is planned. No results exist yet.';
  const script = await generatePodcastScript('SOURCE_ID: "a"\n' + a + '\n\n' + c + '\n\nSOURCE_ID: "b"\n' + b, {selection: 'source-qa'});
  expect(chatCompletion).not.toHaveBeenCalled();
  expect(script.metadata.narrationMode).toBe('source-qa');
  expect(script.segments.map(s => s.speaker)).toEqual(['Alex', 'Sarah', 'Alex', 'Sarah', 'Alex', 'Sarah']);
  expect(script.segments.filter((_, index) => index % 2).map(s => s.text)).toEqual([a, b, c]);
  expect(script.segments[0].text).toMatch(/cedar.*reason/);
  expect(script.segments[2].text).toMatch(/Both passages mention.*cedar trees.*condition/);
  expect(script.segments[4].text).toContain('leave open');
  expect(script.metadata.evidenceSourceIds).toEqual(['a', 'b']);
  expect(script.metadata.segmentEvidence?.[2].evidence.map(item => item.quote)).toEqual([a, b]);
  expect(script.metadata.segmentEvidence?.[3]).toMatchObject({kind: 'quotation', segmentIndex: 3, evidence: [{sourceId: 'b', quote: b}]});
});
it('limits local Q&A to six distinct passages, supports solo and respects cancellation', async () => {
  const source = Array.from({length: 9}, (_, i) => 'Trial ' + Math.max(1, i) + ' is planned for next year.').join('\n\n');
  const script = await generatePodcastScript(source, {selection: 'source-qa', format: 'solo', host1Name: 'Priya'});
  expect(script.segments.every(s => s.speaker === 'Priya')).toBe(true);
  expect(script.segments).toHaveLength(12);
  expect(new Set(script.segments.filter((_,i) => i%2).map(s => s.text)).size).toBe(6);
  await expect(generatePodcastScript(source, {selection: 'source-qa', signal: AbortSignal.abort()})).rejects.toMatchObject({name:'AbortError'});
  await expect(generatePodcastScript(source, {selection: 'source-qa', type: 'deep-dive'})).rejects.toThrow(/separately/);
  expect(chatCompletion).not.toHaveBeenCalled();
});
it("compiles a source-faithful solo script for the chosen host",async()=>{
  vi.mocked(chatCompletion).mockResolvedValue('{"passageIds":["p1"]}');
  const source="No results exist yet. This experiment is planned for next year.";
  const script=await generatePodcastScript(source,{format:'solo',host1Name:'Priya'});
  expect(script.segments.every(s=>s.speaker==='Priya')).toBe(true);
  expect(script.segments.some(s=>s.text===source)).toBe(true);
  expect(script.title).toBe('Guided source discussion');
});
it("rejects malformed JSON before any solo narration",async()=>{
  vi.mocked(chatCompletion).mockResolvedValue('oops');
  await expect(generatePodcastScript('A source.',{format:'solo'})).rejects.toThrow(/not valid episode JSON/);
});
it("rejects invented model-written solo dialogue",async()=>{
  vi.mocked(chatCompletion).mockResolvedValue('{"title":"Results","segments":[{"speaker":"Alex","text":"The planned trial succeeded."}]}');
  await expect(generatePodcastScript('The trial is only planned.',{format:'solo'})).rejects.toThrow(/model-written narration/);
});
it("reads actual passages with two speakers without calling an AI provider", async () => {
  const source = "The Cedar experiment uses 17 blue trays. Testing has not yet begun.";
  const script = await generatePodcastScript(source, { selection: 'source-order', format: 'dialogue' });
  expect(chatCompletion).not.toHaveBeenCalled();
  expect(script.segments.some(s => s.text === source)).toBe(true);
  expect(new Set(script.segments.map(s => s.speaker))).toEqual(new Set(['Alex', 'Sarah']));
  expect(script.metadata.narrationMode).toBe('guided-source');
});
