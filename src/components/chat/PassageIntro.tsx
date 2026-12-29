import { useMemo } from 'react';
import { ArrowUpRight, BookOpen } from 'lucide-react';
import type { Citation } from '@/types/message';

import { passagePreviews, type PreviewSource as Source } from '@/lib/chat/passagePreviews';

export default function PassageIntro({ sources, onOpen }: {
  sources: Source[];
  onOpen?: (citation: Citation) => void;
}) {
  const passages = useMemo(() => onOpen ? passagePreviews(sources) : [], [sources, onOpen]);
  return (
    <section aria-labelledby="passage-intro" className="mx-auto max-w-2xl px-5 py-6 sm:px-8 sm:py-10">
      <h3 id="passage-intro" className="text-2xl font-semibold tracking-tight text-foreground">Explore your sources</h3>
      <p className="mt-2 text-base leading-6 text-muted-foreground">
        Ask a question or search for a phrase.{passages.length > 0 && ' Open a passage to read it in context.'}
      </p>
      {passages.length > 0 && <div className="mt-6 space-y-3">
        {passages.map(item => (
          <button key={item.citation_id} type="button" onClick={() => onOpen?.(item)}
            className="group block w-full rounded-xl border border-border bg-card p-4 text-left transition-colors hover:border-primary/60 hover:bg-primary/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
            <span className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
              <BookOpen aria-hidden className="size-4 shrink-0 text-primary" />
              <span className="truncate">{item.source_title}</span>
              <span className="shrink-0">Line {item.chunk_lines_from}</span>
              <ArrowUpRight aria-hidden className="ml-auto size-4 shrink-0 text-primary" />
            </span>
            <span className="mt-2 block text-base leading-7 text-foreground [overflow-wrap:anywhere]">{item.excerpt}</span>
          </button>
        ))}
      </div>}
    </section>
  );
}
