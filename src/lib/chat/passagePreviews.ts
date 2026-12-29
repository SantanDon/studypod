import type { Citation } from '@/types/message';

export type PreviewSource = { id: string; title: string; type: string; content?: string | null };

function sample(source: PreviewSource, offset: number): Citation | undefined {
  const text = source.content ?? '';
  const video = source.type === 'youtube';
  const window = text.slice(offset, offset + 6000);
  const excerpts = video
    ? /(?:^|\n)(\s*\[\d{1,2}:\d{2}(?::\d{2})?\][^\n]{8,260})(?=\n|$)/g
    : /(?:^|\n|[.!?]\s+)([“‘"'(]?\p{Lu}[^.!?\n]{2,}(?:\r?\n(?!\s*\r?\n)[^.!?\n]+)*[.!?][”’"']?)/gu;
  for (const match of window.matchAll(excerpts)) {
    const excerpt = match[1].trim();
    if (offset && match.index === 0 && match[0].startsWith(excerpt)) continue;
    if (excerpt.length < 18 || excerpt.length > 240 || /copyright|project gutenberg|https?:\/\/|all rights reserved|license agreement/i.test(excerpt)) continue;
    const index = offset + match.index! + match[0].indexOf(excerpt);
    let from = 1;
    for (let i = 0; i < index; i++) if (text[i] === '\n') from++;
    return {
      citation_id: 1, source_id: source.id, source_type: source.type, source_title: source.title, excerpt,
      chunk_lines_from: from, chunk_lines_to: from + excerpt.split('\n').length - 1,
    };
  }
}

export function passagePreviews(sources: PreviewSource[]) {
  const usable = sources.filter(s => s.content?.length).slice(0, 6);
  const results: Citation[] = [];
  for (const fraction of [0, 0.42, 0.72]) {
    for (const source of usable) {
      const citation = sample(source, Math.floor(source.content!.length * fraction));
      if (!citation || results.some(item => item.excerpt === citation.excerpt)) continue;
      results.push({ ...citation, citation_id: results.length + 1 });
      if (results.length === 2) return results;
    }
  }
  return results;
}
