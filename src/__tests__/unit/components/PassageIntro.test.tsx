import { render, fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import PassageIntro from '@/components/chat/PassageIntro';
import { passagePreviews } from '@/lib/chat/passagePreviews';

describe('passage starters', () => {
  const book = { id: 'a', title: 'The Republic', type: 'text', content:
    'Project Gutenberg header for this book.\n\nSocrates asks about\njustice in the city.\nGlaucon changes the subject.' };
  const video = { id: 'b', title: 'Class', type: 'youtube', content: '[0:13] A city is founded on cooperation.' };
  it('opens literal, multiline text and video cues without sending a prompt', () => {
    const open = vi.fn();
    const { rerender } = render(<PassageIntro sources={[book, video]} onOpen={open} />);
    expect(screen.queryByText(/Gutenberg/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Socrates/ }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({
      source_id: 'a', chunk_lines_from: 3, chunk_lines_to: 4, excerpt: 'Socrates asks about\njustice in the city.',
    }));
    fireEvent.click(screen.getByRole('button', { name: /Class/ }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ source_id: 'b', excerpt: video.content }));
    rerender(<PassageIntro sources={[video]} onOpen={open} />);
    expect(screen.queryByText(/Socrates/)).toBeNull();
  });

  it('never simulates an unavailable passage', () => {
    expect(passagePreviews([{ ...book, content: null }])).toEqual([]);
    expect(passagePreviews([{ ...book, content: 'No text.' }])).toEqual([]);
  });
});
