import React, { useState, useCallback } from 'react';
import { MessageSegment, Citation } from '@/types/message';
import { findGuestPassage, passageForStorage } from '@/lib/chat/guestPassage';
import { readLearningSelection } from '@/lib/sources/sourceLearningQuestion';
import LiquidCitation from './LiquidCitation';
import { processMarkdownWithCitations } from './markdownParser';
import { motion, AnimatePresence } from 'framer-motion';

interface MarkdownRendererProps {
  content: string | { segments: MessageSegment[]; citations: Citation[] };
  className?: string;
  onCitationClick?: (citation: Citation) => void;
  isUserMessage?: boolean;
  question?: string;
}

// Some model responses close a standalone bold label with one star. Repair only
// that unambiguous line shape, leaving prose, valid emphasis and code untouched.
export const normalizeAssistantMarkdown = (text: string): string => {
  let fence: { marker: string; length: number } | null = null;

  return text.split('\n').map((line) => {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fence) {
        fence = { marker: marker[0], length: marker.length };
      } else if (marker[0] === fence.marker && marker.length >= fence.length) {
        fence = null;
      }
      return line;
    }
    if (fence) return line;

    return line.replace(
      /^(\s*(?:(?:[-+*]|\d+[.)])\s+|#{1,6}\s+)?)\*\*([^*`\n]{1,100})\*(\s*)$/,
      (_match, prefix: string, label: string, suffix: string) =>
        label.trim() && !/\[\d+\]/.test(label) ? `${prefix}**${label}**${suffix}` : _match
    );
  }).join('\n');
};

const answerReadability = 'min-w-0 break-words [&>p]:text-[15px] [&>p]:leading-7 [&>p]:mb-4 [&>ul]:my-4 [&>ol]:my-4 [&>ul>li]:text-[15px] [&>ol>li]:text-[15px] [&>ul>li]:leading-7 [&>ol>li]:leading-7 [&>ul>li]:mb-2 [&>ol>li]:mb-2';

const FragmentComponent = ({ title, children }: { title: string; children: React.ReactNode }) => {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <div className="my-3 rounded-xl border border-white/10 bg-white/5 overflow-hidden ring-1 ring-white/5 shadow-inner">
      <button 
        onClick={() => setIsOpen(!isOpen)}
        className="w-full flex items-center justify-between px-4 py-2 bg-white/5 hover:bg-white/10 transition-colors duration-200 text-left"
      >
        <span className="text-[10px] font-mono text-blue-400 uppercase tracking-widest">{title}</span>
        <motion.span animate={{ rotate: isOpen ? 180 : 0 }} className="text-gray-500">▼</motion.span>
      </button>
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="px-4 py-3 text-sm text-gray-400 leading-relaxed border-t border-white/5"
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

// Speech often starts halfway through a sentence. Attribute fragments instead
// of completing the speaker's thought or removing qualifiers from the quote.
function PassageText({ text, sourceType }: { text: string; sourceType: string }) {
  const cue = text.match(/^(?:##\s*)?\[((?:\d+:)?\d+:[0-5]\d)\]\s+([\s\S]+)$/u);
  const words = cue?.[2] ?? text;
  if (!/^\p{Ll}/u.test(words)) return <>{text}</>;
  const lead = cue ? <>At <strong>{cue[1]}</strong>, the transcript</>
    : sourceType === 'youtube' ? 'The transcript' : 'The source';
  const stop = /[.!?。！？]["'”’)]*$/u.test(words) ? '' : '.';
  return <>{lead} reads “{words}”{stop}</>;
}

const recallFiller = /^(?:a|an|the|of|is|was|has|had|have|this|that|those|these|being|were|would|could|should|which|where|their|there|because|while|when|during|beside|behind|toward|towards|through|between|among|around|before|after|within|without|under|about|against|along|above|below|from|with|into|over|upon|and|then|than|also|other|another)$/i;

function RecallQuestion({ excerpt }: { excerpt: string }) {
  const words = Array.from(excerpt.matchAll(/[\p{L}\p{N}]+/gu));
  const target = words
    .filter(word => !recallFiller.test(word[0]) && (!/^\d{1,2}$/.test(word[0]) || !excerpt.includes(':')))
    .map(word => {
      const followsArticle = /\b(?:the|an?)\s+$/i.test(excerpt.slice(0, word.index));
      return { word, score: word[0].length + (followsArticle ? 3 : 0) };
    })
    .sort((a, b) => b.score - a.score)[0]?.word ?? words[0];
  const quiz = target && excerpt.replace(/[\p{L}\p{N}]+/gu, word =>
    word.toLowerCase() === target[0].toLowerCase() ? '____' : word);
  return (
    <div className="space-y-2 text-base leading-7 [overflow-wrap:anywhere]">
      <p className="font-medium">{quiz ? 'What belongs in the blank?' : 'Can you recall the selected passage?'}</p>
      {quiz && <p>{quiz}</p>}
      <details>
        <summary className="w-fit cursor-pointer py-2 font-medium text-primary">Reveal answer</summary>
        {target && <p className="font-semibold">{target[0]}</p>}
        <p>{excerpt}</p>
      </details>
    </div>
  );
}

const MarkdownRenderer = ({ content, question, className = '', onCitationClick, isUserMessage = false }: MarkdownRendererProps) => {
  const [hoveredCitation, setHoveredCitation] = useState<number | null>(null);

  const handleCitationHover = useCallback((index: number | null) => {
    setHoveredCitation(index);
  }, []);
  const containerClassName = `${isUserMessage ? 'min-w-0 break-words' : answerReadability} ${className}`.trim();
  const prompt = isUserMessage && typeof content === 'string' && readLearningSelection(content);
  if (prompt) return <p className={containerClassName}>{prompt.label}</p>;

  const renderContent = (segments: MessageSegment[], citations: Citation[]) => {
    return segments.map((segment, idx) => {
      if (segment.type === 'fragment') {
        const match = segment.text.match(/\[FRAGMENT:\s*(.*?)\]([\s\S]*)/);
        if (match) {
          return <FragmentComponent key={idx} title={match[1]}>{match[2]}</FragmentComponent>;
        }
      }
      
      return (
        <React.Fragment key={idx}>
          {processMarkdownWithCitations(
            [isUserMessage ? segment : { ...segment, text: normalizeAssistantMarkdown(segment.text) }],
            citations, 
            onCitationClick, 
            isUserMessage,
            hoveredCitation,
            handleCitationHover
          )}
        </React.Fragment>
      );
    });
  };

  if (typeof content === 'object' && 'segments' in content) {
    // Only render a pair when both saved quotations match their citations.
    // Source text is plain text, including anything resembling an image or link.
    if (!isUserMessage && Array.isArray(content.citations) && content.citations.length === 2 &&
        content.citations.every(item => typeof item?.excerpt === 'string' && item.excerpt.length <= 1200 &&
          item.excerpt.trim() && typeof item.source_id === 'string' && item.source_id && /^[1-9]\d*$/.test(String(item.citation_id)))) {
      const [first, second] = content.citations;
      const expected = content.citations.map(item =>
        "Matching passage [" + item.citation_id + "]\n\n" + passageForStorage(item.excerpt || "")
      ).join("\n\n");
      if (first.source_id !== second.source_id &&
          String(first.citation_id) !== String(second.citation_id) &&
          content.segments.map(part => part.text).join('') === expected) {
        return (
          <ol className="divide-y divide-border" aria-label="Passages from both sources">
            {content.citations.map(item => (
              <li key={item.source_id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                <LiquidCitation index={Number(item.citation_id)} citation={item} onCitationClick={onCitationClick} showSource />
                <p className="text-base leading-7 text-foreground [overflow-wrap:anywhere]">
                  <PassageText text={item.excerpt!} sourceType={item.source_type} />
                </p>
              </li>
            ))}
          </ol>
        );
      }
    }
    // Only shorten a stored extractive response when the full text agrees
    // with its one citation. Never rewrite generated answers or saved rows.
    const citation = content.citations?.length === 1 ? content.citations[0] : undefined;
    const excerpt = citation?.excerpt;
    if (!isUserMessage && citation && typeof excerpt === 'string' && excerpt.length <= 1200) {
      const raw = content.segments.map(part => part.text).join('');
      const match = raw.match(/^(?:Matching|Related) passage \[(\d+)\]\s+([\s\S]+)$/);
      const related = raw.startsWith('Related passage ');
      const quote = match?.[2].replace(/\s+/g, ' ').trim();
      if (match && String(citation.citation_id) === match[1] &&
          (quote === excerpt.replace(/\s+/g, ' ').trim() || quote === passageForStorage(excerpt).trim())) {
        const selection = question && readLearningSelection(question);
        const practice = !related && selection && selection.action === 'practice' &&
          selection.sourceTitle === citation.source_title && selection.passage.startsWith(excerpt);
        const focus = !related && !selection && question && findGuestPassage(question, [{
          id: citation.source_id, title: citation.source_title, type: citation.source_type, content: excerpt,
        }])?.excerpt;
        return (
          <div className="space-y-2 break-words">
            {related && <p className="text-sm font-medium text-foreground">I couldn’t confirm that detail in your sources. This passage may help.</p>}
            {practice ? <RecallQuestion excerpt={excerpt} /> : <p className="text-base leading-7 text-foreground [overflow-wrap:anywhere]">
              <PassageText text={focus || excerpt} sourceType={citation.source_type} />
            </p>}
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>{related ? 'Related passage' : selection ? 'Selected passage' : 'Matching passage'}</span>
              <LiquidCitation index={Number(match[1])} citation={citation} onCitationClick={onCitationClick} showSource />
            </div>
          </div>
        );
      }
    }
    return (
      <div className={containerClassName}>
        {renderContent(content.segments, content.citations)}
      </div>
    );
  }

  const textContent = typeof content === 'string' ? content : '';
  const segments: MessageSegment[] = [{ text: textContent }];
  const citations: Citation[] = [];
  
  return (
    <div className={containerClassName}>
      {renderContent(segments, citations)}
    </div>
  );
};

export default React.memo(MarkdownRenderer);
