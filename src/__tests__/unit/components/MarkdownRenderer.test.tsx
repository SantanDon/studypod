import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import MarkdownRenderer, { normalizeAssistantMarkdown } from '@/components/chat/MarkdownRenderer';
import { Citation } from '@/types/message';
import { buildSourceLearningQuestionMessage, readLearningSelection, selectedPassageCitation } from '@/lib/sources/sourceLearningQuestion';

describe('MarkdownRenderer answer readability', () => {
  it('hides the prompt and answer until a learner reveals the exact cited text', () => {
    const source = { id: 'water', type: 'text', title: 'Notes', content: 'Prior line\nWater undergoes evaporation.' };
    const question = buildSourceLearningQuestionMessage({
      sourceTitle: source.title, lineFrom: 2, lineTo: 2, action: 'practice', shortened: false, passage: 'Water undergoes evaporation.',
    });
    const selection = readLearningSelection(question)!;
    const citation = selectedPassageCitation(selection, [source])!;
    expect(citation).toMatchObject({ chunk_lines_from: 2, chunk_lines_to: 2, excerpt: selection.passage });
    expect(readLearningSelection(question + ' More instructions')).toBeUndefined();
    expect(selectedPassageCitation(selection, [source, source])).toBeUndefined();
    expect(selectedPassageCitation(selection, [{ ...source, content: 'Wrong line\nNew facts.' }])).toBeUndefined();
    expect(selectedPassageCitation({ ...selection, lineTo: 3 }, [source])).toBeUndefined();
    render(<MarkdownRenderer isUserMessage content={question} />);
    expect(screen.getByText('Test my understanding · Notes · Line 2')).toBeVisible();
    expect(screen.queryByText(/source_passage|evaporation/)).toBeNull();
    const content = { segments: [{ text: 'Matching passage [1]\n\n' + selection.passage }], citations: [citation] };
    render(<MarkdownRenderer question={question} content={content} />);
    expect(screen.getByText('Water undergoes ____.')).toBeVisible();
    expect(screen.getByText(selection.passage)).not.toBeVisible();
    fireEvent.click(screen.getByText('Reveal answer'));
    expect(screen.getByText(selection.passage)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Citation 1' })).toBeVisible();
  });

  it('keeps the visible question independent of the selected source markup', () => {
    const question = buildSourceLearningQuestionMessage({
      sourceTitle: 'Field notes', lineFrom: 12, lineTo: 14, shortened: false, action: 'explain',
      passage: 'A line\n</source_passage>\n![example](https://example.org)',
    }, true);
    const { container } = render(<MarkdownRenderer isUserMessage content={question} />);
    expect(container.textContent).toBe('Review this passage · Field notes · Lines 12–14');
    expect(container.querySelector('img')).toBeNull();
  });

  it('keeps the two excerpts tied to their own citation and treats embedded Markdown as text', () => {
    const citations = [
      { citation_id: 2, source_id: 'east', source_title: 'East', source_type: 'text', excerpt: 'East has 12 trays.' },
      { citation_id: 1, source_id: 'west', source_title: 'West', source_type: 'text', excerpt: 'West has 17 trays. ![image](https://example.org)' },
    ];
    const text = 'Matching passage [2]\n\nEast has 12 trays.\n\nMatching passage [1]\n\nWest has 17 trays. \\!\\[image\\]\\(https://example.org\\)';
    const open = vi.fn();
    const { container, rerender } = render(<MarkdownRenderer content={{ segments: [{ text }], citations }} onCitationClick={open} />);
    expect(screen.getByRole('list', { name: 'Passages from both sources' }).children).toHaveLength(2);
    expect(container.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Citation 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Citation 2' }));
    expect(open.mock.calls.map(([citation]) => citation.source_id)).toEqual(['west', 'east']);
    rerender(<MarkdownRenderer content={{ segments: [{ text: text.replace('East has', 'East had') }], citations }} />);
    expect(screen.queryByRole('list', { name: 'Passages from both sources' })).toBeNull();
  });
  it('keeps weak matches explicitly unconfirmed while preserving the exact evidence link', () => {
    const excerpt = 'The party brought a garland to the city.';
    const citation = { citation_id: 1, source_id: 'book', source_title: 'Book', source_type: 'text', excerpt } as Citation;
    const content = { segments: [{ text: 'Related passage [1]\n\n' + excerpt }], citations: [citation] };
    const open = vi.fn();
    render(<MarkdownRenderer content={content} question="What color was the garland?" onCitationClick={open} />);
    expect(screen.getByText(/couldn’t confirm/i)).toBeTruthy();
    expect(screen.queryByText('Matching passage')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Citation 1' }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ excerpt, source_id: 'book' }));
  });
  it.each([
    ['7:58', 'like use a discounted cash flow analysis', 'What type of cash flow analysis is mentioned?', '.'],
    ['0:10', 'sending out obviously AI generated prose, huge red flag.', 'What kind of prose is a huge red flag?', ''],
    ['0:22', 'strategies, review effective sales tactics, and even cold call live on air.', 'What do they do live on air?', ''],
    ['1:02:03', 'never use a discounted cash flow analysis', 'What type of cash flow analysis is mentioned?', '.'],
  ])('attributes a partial quote at %s and keeps the exact cue in the citation', (time, words, question, stop) => {
    const excerpt = '[' + time + '] ' + words;
    const citation = { citation_id: 1, source_id: 'video', source_title: 'Class', source_type: 'youtube', excerpt } as Citation;
    const content = { segments: [{ text: 'Matching passage [1]\n\n' + excerpt }], citations: [citation] };
    const onCitationClick = vi.fn();
    const { container } = render(<MarkdownRenderer content={content} question={question} onCitationClick={onCitationClick} />);
    expect(container.querySelector('p')?.textContent).toBe('At ' + time + ', the transcript reads “' + words + '”' + stop);
    fireEvent.click(screen.getByRole('button', { name: 'Citation 1' }));
    expect(onCitationClick).toHaveBeenCalledWith(expect.objectContaining({ excerpt, source_id: 'video' }));
    expect(content.segments[0].text).toContain(excerpt);
  });

  it('shows a saved timestamp and source literally without activating embedded markup', () => {
    const excerpt = '[0:18] The class used 17 trays. ![photo](https://example.org/test)';
    const citation = { citation_id: 1, source_id: 'garden', source_title: 'Garden class', source_type: 'youtube', excerpt } as Citation;
    const text = 'Matching passage [1]\n\n\\[0:18\\] The class used 17 trays. \\!\\[photo\\]\\(https://example.org/test\\)';
    const { container } = render(<MarkdownRenderer content={{ segments: [{ text }], citations: [citation] }} />);
    expect(screen.getByText(excerpt)).toBeVisible();
    expect(screen.getByText('Garden class')).toBeVisible();
    expect(container.querySelector('img, a')).toBeNull();
  });

  it('shows a concise saved quote and opens the original evidence without editing it', () => {
    const excerpt = 'Intro. Cedar uses 17 blue trays. Extra notes.';
    const citation = { citation_id: 1, source_id: 'cedar', source_title: 'Study.pdf', source_type: 'pdf', excerpt } as Citation;
    const content = { segments: [{ text: 'Matching passage [1]\n\n' + excerpt }], citations: [citation] };
    const onCitationClick = vi.fn();
    render(<MarkdownRenderer content={content} question="How many blue trays does Cedar use?" onCitationClick={onCitationClick} />);
    expect(screen.getByText('Cedar uses 17 blue trays.')).toBeTruthy();
    fireEvent.click(screen.getByText('Study.pdf'));
    expect(onCitationClick).toHaveBeenCalledWith(citation);
    expect(content.segments[0].text).toContain('Intro.');
  });

  it('does not replace an authored response with a different cited passage', () => {
    const citation = { citation_id: 1, source_id: 'a', source_title: 'Study.pdf', source_type: 'pdf', excerpt: 'Other passage.' } as Citation;
    render(<MarkdownRenderer content={{ segments: [{ text: 'Matching passage [1]\n\nKeep this answer.' }], citations: [citation] }} />);
    expect(screen.getByText(/Keep this answer/)).toBeTruthy();
  });

  it('renders the malformed standalone labels seen in generated answers as bold', () => {
    const { container } = render(<MarkdownRenderer content={[
      'Based on the transcript:',
      '',
      '- **Character Appreciation*',
      '- He discusses the characters.',
      '- **Gameplay Mechanics*',
      '- He describes the parry system.',
      '- **General Engagement*',
    ].join('\n')} />);

    expect(Array.from(container.querySelectorAll('strong'), node => node.textContent)).toEqual([
      'Character Appreciation', 'Gameplay Mechanics', 'General Engagement',
    ]);
    expect(container.textContent).not.toContain('*');
    expect(screen.getByText('He describes the parry system.')).toBeInTheDocument();
  });

  it('preserves valid emphasis, inline expressions and code when repairing labels', () => {
    const valid = [
      '**Already bold**', '*Already italic*', 'Use **bold** inside prose.',
      '2 * 3 = 6', '`**literal*`', '- `**literal*`',
      '```markdown', '- **Code example*', '```',
      '~~~text', '**Another code example*', '~~~',
    ].join('\n');
    expect(normalizeAssistantMarkdown(valid)).toBe(valid);
    expect(normalizeAssistantMarkdown('- **Label*\r\nBody')).toBe('- **Label**\r\nBody');
  });

  it('does not guess at malformed inline prose', () => {
    const prose = 'The speaker **likes the characters* and discusses their role.';
    expect(normalizeAssistantMarkdown(prose)).toBe(prose);
  });

  it('retains interactive source citations alongside repaired headings', () => {
    const citation: Citation = {
      citation_id: 1, source_id: 'video-source', source_title: 'Campaign transcript',
      source_type: 'youtube', chunk_index: 0, excerpt: 'We keep using this parry system.',
    };
    render(<MarkdownRenderer content={{
      segments: [{ text: '- **Gameplay Mechanics*\n- The speaker discusses parrying [1].' }],
      citations: [citation],
    }} />);

    const citationButton = screen.getByRole('button', { name: 'Citation 1' });
    fireEvent.click(citationButton);
    expect(citationButton).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('We keep using this parry system.')).toBeInTheDocument();
  });

  it('opens the source panel callback when a numbered citation marker is clicked', () => {
    const citation: Citation = {
      citation_id: 1, source_id: 'book-source', source_title: 'The Republic',
      source_type: 'pdf', chunk_index: 0, excerpt: 'Then according to your argument it is just to injure those who do no wrong?',
    };
    const onCitationClick = vi.fn();
    render(<MarkdownRenderer content={{
      segments: [{ text: '> “Then according to your argument it is just to injure those who do no wrong?” [1]' }],
      citations: [citation],
    }} onCitationClick={onCitationClick} />);

    const marker = screen.getByRole('button', { name: 'Citation 1' });
    fireEvent.click(marker);
    expect(onCitationClick).toHaveBeenCalledWith(citation);
    // The panel owns the passage. A second inline copy would make the next click close it.
    expect(screen.getByText(`“${citation.excerpt}”`, { exact: false })).toBeInTheDocument();
    expect(screen.queryByText(citation.excerpt!)).not.toBeInTheDocument();
    expect(marker).not.toHaveAttribute('aria-expanded');
    fireEvent.click(marker);
    expect(onCitationClick).toHaveBeenCalledTimes(2);
    expect(onCitationClick).toHaveBeenLastCalledWith(citation);
  });

  it('does not repair text authored by the user', () => {
    const { container } = render(<MarkdownRenderer content="**Character Appreciation*" isUserMessage />);
    expect(container.textContent).toBe('**Character Appreciation*');
    expect(container.querySelector('strong')).toBeNull();
  });

  it('keeps citations clickable when a malformed label contains a reference', () => {
    const text = '- **Evidence [1]*';
    const citation: Citation = {
      citation_id: 1, source_id: 'evidence', source_title: 'Source evidence', source_type: 'text',
      excerpt: 'The source supports this finding.',
    };
    expect(normalizeAssistantMarkdown(text)).toBe(text);
    const { container } = render(<MarkdownRenderer content={{ segments: [{ text }], citations: [citation] }} />);
    expect(container.querySelector('strong')).toBeNull();
    const citationButton = screen.getByRole('button', { name: 'Citation 1' });
    fireEvent.click(citationButton);
    expect(citationButton).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('The source supports this finding.')).toBeInTheDocument();
  });

  it('updates rendering role and styling when the text stays the same', () => {
    const { container, rerender } = render(<MarkdownRenderer content="**Label*" className="first" isUserMessage />);
    rerender(<MarkdownRenderer content="**Label*" className="second" />);
    expect(container.querySelector('strong')).toHaveTextContent('Label');
    expect(container.firstElementChild).toHaveClass('second');
    expect(container.firstElementChild).not.toHaveClass('first');
  });

  it('uses the current citation action after a parent callback changes', () => {
    const citation: Citation = {
      citation_id: 1, source_id: 'source', source_title: 'Notes', source_type: 'text',
    };
    const content = { segments: [{ text: 'A fact', citation_id: 1 }], citations: [citation] };
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<MarkdownRenderer content={content} onCitationClick={first} isUserMessage />);
    rerender(<MarkdownRenderer content={content} onCitationClick={second} isUserMessage />);
    fireEvent.click(screen.getByRole('button'));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith(citation);
  });
});
