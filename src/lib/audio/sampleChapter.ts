type SampleSection = {
  narratable?: boolean;
  sectionKind?: string;
  charCount?: number;
};

// Prefer a full preview's worth of prose over a cover, epigraph or short heading.
export function sampleChapter<T extends SampleSection>(chapters: T[] = []): T | undefined {
  const readable = chapters.filter(chapter => chapter.narratable !== false && chapter.charCount !== 0);
  const body = readable.filter(chapter => chapter.sectionKind !== "front-matter");
  return body.find(chapter => (chapter.charCount ?? 0) >= 1200)
    ?? body.find(chapter => (chapter.charCount ?? 0) >= 180)
    ?? body[0]
    ?? readable[0];
}
