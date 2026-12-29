import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SourceContentViewer from '@/components/chat/SourceContentViewer';
import SourcesSidebar from '@/components/notebook/SourcesSidebar';
import { buildSourceLearningQuestionMessage, claimSourceLearningQuestion, consumeQueuedSourceLearningQuestion, createSourceLearningQuestion, MAX_LEARNING_PASSAGE_LENGTH, queueSourceLearningQuestion, SOURCE_LEARNING_QUESTION_EVENT } from '@/lib/sources/sourceLearningQuestion';
import type { Citation } from '@/types/message';

vi.mock('@/hooks/useSources', () => ({
  useSources: () => ({
    sources: [
      { id: 'maple', title: 'Maple', type: 'text', content: 'Maple\nTulips.', processing_status: 'completed' },
      { id: 'cedar', title: 'Cedar', type: 'text', content: 'Cedar\nThe class kept 83 gold boxes.', processing_status: 'completed' },
      {
        id: 'garden', title: 'Garden class', type: 'youtube', processing_status: 'completed',
        url: 'https://www.youtube.com/watch?v=ZZZZZZZZZZZ&t=5s',
        content: 'Introduction\n[0:18] The class used 17 blue trays.\n[0:27] The trays went outside.',
        metadata: {
          providerCapabilities: { seekableCitations: true },
          transcriptSegments: [
            { text: 'The class used 17 blue trays.', offset: 18000, duration: 9000 },
            { text: 'The trays went outside.', offset: 27000, duration: 4000 },
          ],
        },
      },
    ],
  }),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'reader' } }) }));
vi.mock('@/hooks/useGuest', () => ({ useGuest: () => ({}) }));
vi.mock('@/hooks/useSourceDelete', () => ({ useSourceDelete: () => ({}) }));
vi.mock('@/hooks/useWebsiteProcessing', () => ({ useWebsiteProcessing: () => ({}) }));
vi.mock('@/hooks/useDocumentProcessing', () => ({ useDocumentProcessing: () => ({}) }));
vi.mock('@/hooks/useDocuments', () => ({ useDocuments: () => ({}) }));
vi.mock('@/components/notebook/AddSourcesDialog', () => ({ default: () => null }));
vi.mock('@/components/notebook/RenameSourceDialog', () => ({ default: () => null }));

const owner = JSON.stringify(['account', 'reader']);
const citation: Citation = { citation_id: 1, source_id: 'source-a', source_title: 'Cell biology', source_type: 'text', chunk_lines_from: 2, chunk_lines_to: 3, excerpt: 'Untrusted model-generated excerpt' };
const content = 'Outside the selection\nMitochondria release usable energy.\nCells use that energy for work.\nAlso outside';

afterEach(() => { cleanup(); vi.restoreAllMocks(); sessionStorage.clear(); });
beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); });

describe('source learning passage and delivery', () => {
  it('announces every cited line together without adding neighboring text', () => {
    render(<SourceContentViewer citation={citation} sourceContent={content} />);
    const passage = screen.getByRole('group', { name: 'Cell biology, lines 2–3' });
    expect(passage).toHaveAccessibleDescription('Mitochondria release usable energy. Cells use that energy for work.');
  });

  it('rejects legacy, displaced and malformed passage requests before claim', () => {
    const book = 'legacy-storage';
    const other = JSON.stringify(['account', 'other']);
    const request = createSourceLearningQuestion(book, citation, content, 'practice', owner)!;
    expect(createSourceLearningQuestion(book, citation, content, 'practice', null)).toBeNull();
    const legacy = JSON.stringify({ ...request, listener: undefined });
    sessionStorage.setItem('studypod:source-learning:' + book, legacy);
    expect(consumeQueuedSourceLearningQuestion(book, owner)).toBeNull();
    const key = 'studypod:source-learning:v2:' + JSON.stringify([other, book]);
    for (const malformed of [legacy, JSON.stringify(request), 'broken-json']) {
      sessionStorage.setItem(key, malformed);
      expect(consumeQueuedSourceLearningQuestion(book, other)).toBeNull();
    }
    expect(claimSourceLearningQuestion(request, book, other)).toBe(false);
    expect(claimSourceLearningQuestion(request, book, null)).toBe(false);
    expect(claimSourceLearningQuestion(request, book, owner)).toBe(true);
  });
  it.each(['auto', 'hidden'])('aligns the citation in the active scroller when the viewer overflow is %s', async overflowY => {
    const { container } = render(
      <div className="notebook-source-viewer" style={{ overflowY }}>
        <SourceContentViewer citation={citation} sourceContent={content} />
      </div>
    );
    const viewer = container.firstElementChild as HTMLElement;
    const viewport = container.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')!;
    const line = container.querySelector<HTMLElement>('[data-cited-line="2"]')!;
    vi.spyOn(line, 'getBoundingClientRect').mockReturnValue({ top: 520 } as DOMRect);
    Object.defineProperty(viewer, 'clientHeight', { value: 400 });
    Object.defineProperty(viewport, 'clientHeight', { value: 240 });
    await waitFor(() => expect([viewer.scrollTop, viewport.scrollTop]).toEqual(
      overflowY === 'auto' ? [320, 0] : [0, 400]
    ));
  });

  it('searches the saved transcript from a citation and returns to the exact original passage', () => {
    const text = ['Intro', '[0:18] Blue trays', ...Array(9).fill('Another line'), '[1:42] Juniper', 'Untimed juniper'].join('\n');
    const video = { ...citation, source_type: 'youtube', chunk_lines_to: 2 };
    render(<SourceContentViewer isVideoPassage sourceContent={text} citation={video} sourceUrl="https://youtu.be/ZZZZZZZZZZZ" />);
    const search = screen.getByRole('searchbox', { name: 'Find words in transcript' });
    fireEvent.change(search, { target: { value: 'JUNIPER' } });
    expect(screen.getByRole('link', { name: /Juniper/ })).toHaveAttribute('href', 'https://youtu.be/ZZZZZZZZZZZ?t=102s');
    expect(screen.getByText('Untimed juniper').closest('a')).toBeNull();
    expect(screen.queryByText('Blue trays')).toBeNull();
    fireEvent.change(search, { target: { value: 'never matched' } });
    expect(screen.getByRole('status')).toHaveTextContent('No matching passages.');
    fireEvent.click(screen.getByRole('button', { name: 'Back to citation' }));
    expect(search).toHaveFocus();
    expect(screen.getByRole('link', { name: /Watch at 0:18/ })).toHaveAttribute('href', 'https://youtu.be/ZZZZZZZZZZZ?t=18s');
    expect(screen.getByText('Blue trays').closest('[data-cited-line]')).toHaveAttribute('data-cited-line', '2');
  });

  it('keeps one highlighted transcript with an exact keyboard-accessible video link and one return control', async () => {
    const onReturn = vi.fn();
    const onClose = vi.fn();
    const video = { ...citation, source_id: 'garden', source_title: 'Garden class', source_type: 'youtube', chunk_lines_to: 2 };
    const { container } = render(<SourcesSidebar notebookId="book" hasSource selectedCitation={video}
      returnToCitationOrigin="chat" onReturnToCitationOrigin={onReturn} onCitationClose={onClose} />);
    const watch = await screen.findByRole('link', { name: /Watch at 0:18 on YouTube/ });
    expect(screen.getByRole('heading', { name: 'Garden class' })).toBeVisible();
    expect(screen.getAllByText('Garden class')).toHaveLength(1);
    expect(screen.getAllByText(/17 blue trays/)).toHaveLength(1);
    expect(screen.queryByTestId('youtube-transcript-timeline')).not.toBeInTheDocument();
    const line = container.querySelector('[data-cited-line="2"]');
    expect(line).toHaveFocus();
    expect(line).toHaveAccessibleName('Garden class, line 2');
    expect(line).toHaveAccessibleDescription('The class used 17 blue trays.');
    expect(line).toHaveTextContent('The class used 17 blue trays.');
    expect(line).toContainElement(watch);
    expect(watch).toHaveAttribute('href', 'https://www.youtube.com/watch?v=ZZZZZZZZZZZ&t=18s');
    await userEvent.setup().tab();
    expect(watch).toHaveFocus();
    expect(screen.getAllByRole('button', { name: /Back to/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Chat' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it.each([
    'javascript://youtube.com/watch?v=ZZZZZZZZZZZ',
    'https://youtube.com.example.org/watch?v=ZZZZZZZZZZZ',
    'http://www.youtube.com/watch?v=ZZZZZZZZZZZ',
    'https://www.youtube.com/redirect?q=https://example.org/',
    'invalid',
  ])('never links an untrusted source or supplied seek URL (%s)', unsafe => {
    const props = {
      citation: { ...citation, source_type: 'youtube', chunk_lines_to: 2, seek_url: unsafe },
      sourceContent: 'First\n[0:18] Hello',
      sourceUrl: unsafe,
      sourceMetadata: {
        providerCapabilities: { seekableCitations: true },
        transcriptSegments: [{ text: 'Hello', offset: 18000, duration: 3000 }],
      },
    };
    const { rerender } = render(<SourceContentViewer {...props} isVideoPassage />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('[0:18] Hello')).toBeVisible();
    rerender(<SourceContentViewer {...props} isOpenedFromSourceList />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    rerender(<SourceContentViewer {...props} isVideoPassage sourceUrl="https://youtu.be/ZZZZZZZZZZZ" />);
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://youtu.be/ZZZZZZZZZZZ?t=18s');
  });

  it.each([
    ['whisper-local', 'On-device transcript (Whisper)'],
    ['user', 'Reader-supplied transcript'],
  ])('identifies the origin of a %s passage', (provider, label) => {
    render(<SourceContentViewer notebookId="book" isVideoPassage
      citation={{ ...citation, source_type: 'youtube' }} sourceContent={content}
      sourceMetadata={{ transcriptProvider: provider }} />);
    expect(screen.getByText(label, { exact: false })).toBeInTheDocument();
  });

  it('uses a supplied seek link and avoids guessing from repeated or inferred captions', () => {
    const video = { ...citation, source_type: 'youtube', chunk_lines_to: 2 };
    const url = 'https://www.youtube.com/watch?v=ZZZZZZZZZZZ';
    const segment = { text: 'Hello', offset: 18000, duration: 3000 };
    const props = { isVideoPassage: true, sourceContent: 'First\nHello', sourceUrl: url, citation: video };
    const { rerender } = render(<SourceContentViewer {...props} sourceMetadata={{ transcriptSegments: [segment] }} />);
    expect(screen.getByRole('link')).toHaveAttribute('href', url + '&t=18s');
    rerender(<SourceContentViewer {...props} sourceMetadata={{ transcriptSegments: [segment, { ...segment, offset: 27000 }] }} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    rerender(<SourceContentViewer {...props} sourceMetadata={{ transcriptSegments: [{ ...segment, timingSource: 'inferred' }] }} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    rerender(<SourceContentViewer {...props} citation={{ ...video, seek_url: url + '&t=75s', timestamp_label: '1:15' }} />);
    expect(screen.getByRole('link', { name: /Watch at 1:15/ })).toHaveAttribute('href', url + '&t=75s');
  });

  it('switches the open document to the cited passage and never falls back to stale content', async () => {
    const setSelectedCitation = vi.fn();
    const props = { notebookId: 'book', hasSource: true, setSelectedCitation };
    const { rerender, container } = render(<SourcesSidebar {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open source Maple' }));
    rerender(<SourcesSidebar {...props} selectedCitation={setSelectedCitation.mock.calls.at(-1)![0]} />);
    expect(await screen.findByText('Tulips.')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Source: Maple' })).toHaveFocus();

    const cedar = { ...citation, source_id: 'cedar', source_title: 'Cedar', chunk_lines_to: 2 };
    rerender(<SourcesSidebar {...props} selectedCitation={cedar} />);
    expect(container.querySelector('[data-cited-line="2"]')).toHaveTextContent('The class kept 83 gold boxes.');
    const line = screen.getByRole('group', { name: 'Cedar, line 2' });
    expect(line).toHaveFocus();
    expect(line).toHaveAccessibleDescription('The class kept 83 gold boxes.');
    const back = screen.getByRole('button', { name: 'Back to source list' });
    back.focus();
    rerender(<SourcesSidebar {...props} selectedCitation={cedar} />);
    expect(back).toHaveFocus();
    expect(screen.queryByText('Tulips.')).not.toBeInTheDocument();

    rerender(<SourcesSidebar {...props} selectedCitation={{ ...cedar, source_id: 'missing' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('This source is unavailable.');
    expect(screen.queryByTestId('source-content-viewer')).not.toBeInTheDocument();
  });

  it('extracts the actual cited lines rather than trusting a generated excerpt', () => {
    const request = createSourceLearningQuestion('book-extract', citation, content, 'explain', owner)!;
    expect(request.passage).toBe('Mitochondria release usable energy.\nCells use that energy for work.');
    expect(request.sourceId).toBe('source-a');
    expect(buildSourceLearningQuestionMessage(request)).not.toContain(citation.excerpt);
  });
  it.each([{ chunk_lines_from: 0 }, { chunk_lines_to: 99 }, { chunk_lines_from: 3, chunk_lines_to: 2 }, { chunk_lines_from: undefined }, { citation_id: -1 }])('rejects unsupported citation selections %o', (overrides) => {
    expect(createSourceLearningQuestion('book-invalid', { ...citation, ...overrides }, content, 'explain', owner)).toBeNull();
  });
  it('bounds long source excerpts and states that they were shortened', () => {
    const request = createSourceLearningQuestion('book-long', { ...citation, chunk_lines_from: 1, chunk_lines_to: 1 }, 'a'.repeat(5000), 'practice', owner)!;
    expect(request.passage).toHaveLength(MAX_LEARNING_PASSAGE_LENGTH);
    expect(request.shortened).toBe(true);
    const message = buildSourceLearningQuestionMessage(request);
    expect(message).toContain('Ask exactly one source-grounded question, then wait for my answer');
    expect(message).toContain('Do not give the answer');
    expect(message).toContain('(excerpt shortened)');
  });
  it('keeps a mobile handoff scoped to its notebook and claims it once across queue and events', () => {
    const request = createSourceLearningQuestion('book-queue', citation, content, 'practice', owner)!;
    queueSourceLearningQuestion(request);
    expect(consumeQueuedSourceLearningQuestion('different-book', owner)).toBeNull();
    expect(claimSourceLearningQuestion(request, 'different-book', owner)).toBe(false);
    expect(consumeQueuedSourceLearningQuestion('book-queue', owner)).toEqual(request);
    expect(claimSourceLearningQuestion(request, 'book-queue', owner)).toBe(true);
    expect(claimSourceLearningQuestion(request, 'book-queue', owner)).toBe(false);
    expect(consumeQueuedSourceLearningQuestion('book-queue', owner)).toBeNull();
  });
  it('works with session storage blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const request = createSourceLearningQuestion('book-storage', citation, content, 'explain', owner)!;
    expect(() => queueSourceLearningQuestion(request)).not.toThrow();
    expect(consumeQueuedSourceLearningQuestion('book-storage', owner)).toEqual(request);
  });
  it('offers passage actions only for a real citation and sends the selected source passage', () => {
    const listener = vi.fn();
    window.addEventListener(SOURCE_LEARNING_QUESTION_EVENT, listener);
    const { rerender } = render(<SourceContentViewer notebookId="book-viewer" citation={citation} sourceContent={content} />);
    fireEvent.click(screen.getByRole('button', { name: 'Test my understanding' }));
    expect(listener).toHaveBeenCalledTimes(1);
    const request = (listener.mock.calls[0][0] as CustomEvent).detail;
    expect(request).toMatchObject({ action: 'practice', sourceId: 'source-a', passage: 'Mitochondria release usable energy.\nCells use that energy for work.' });
    rerender(<SourceContentViewer notebookId="book-viewer" citation={citation} sourceContent={content} isOpenedFromSourceList />);
    expect(screen.queryByRole('button', { name: 'Explain this passage' })).not.toBeInTheDocument();
    window.removeEventListener(SOURCE_LEARNING_QUESTION_EVENT, listener);
  });
});

it('finds late video passages and preserves the original offset', () => {
  const transcriptSegments = Array.from({ length: 321 }, (_, i) => ({
    text: i === 320 ? 'Closing remarks' : 'Line ' + i, offset: i * 5000, duration: 5000,
  }));
  render(<SourceContentViewer isOpenedFromSourceList citation={{ ...citation, citation_id: -1, source_type: 'youtube', chunk_lines_from: undefined, chunk_lines_to: undefined }} sourceContent={content}
    sourceUrl="https://www.youtube.com/watch?v=OQ0OOzOwsJY" sourceMetadata={{ transcriptSegments, providerCapabilities: { seekableCitations: true } }} />);
  fireEvent.click(screen.getByText('Show more (221 left)'));
  expect(screen.getByText('Line 199')).toBeVisible();
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: 'CLOSING' } });
  expect(screen.getByText('Closing remarks').closest('a')).toHaveAttribute('href', 'https://www.youtube.com/watch?v=OQ0OOzOwsJY&t=1600s');
  fireEvent.change(input, { target: { value: 'missing' } });
  expect(screen.getByText('No matching passages.')).toBeVisible();
});
