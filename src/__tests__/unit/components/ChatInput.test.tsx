import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ChatInput from '@/components/chat/ChatInput';
import { CHAT_FOLLOW_UP_PROMPTS } from '@/config/prompts';

describe('ChatInput Component', () => {
  const mockOnMessageChange = vi.fn();
  const mockOnSend = vi.fn();
  const mockOnExampleQuestionClick = vi.fn();

  const defaultProps = {
    message: '',
    onMessageChange: mockOnMessageChange,
    onSend: mockOnSend,
    disabled: false,
    isLoading: false,
    sourceCount: 3,
    exampleQuestions: [],
    onExampleQuestionClick: mockOnExampleQuestionClick,
    placeholder: 'Start typing...',
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    [19, '19 messages left'],
    [1, '1 message left'],
    [0, '0 messages left'],
  ] as const)('names the guest allowance at %i and makes room while typing', (remainingMessages, label) => {
    const props = { ...defaultProps, remainingMessages };
    const { rerender } = render(<ChatInput {...props} />);
    const input = screen.getByRole('textbox', { name: 'Chat message' });
    expect(screen.getByText(label)).toBeVisible();
    expect(input).toHaveAccessibleDescription(label);
    rerender(<ChatInput {...props} message="What happened?" />);
    expect(screen.queryByText(label)).toBeNull();
    expect(input).not.toHaveAttribute('aria-describedby');
  });

  it('renders input field with placeholder', () => {
    render(<ChatInput {...defaultProps} />);
    const input = screen.getByPlaceholderText('Start typing...');
    expect(input).toBeInTheDocument();
  });

  it('offers local passage search only for a ready guest question and keeps Send separate', () => {
    const search = vi.fn();
    const props = { ...defaultProps, message: 'Where was the letter?' };
    const button = () => screen.queryByRole('button', { name: 'Find passage on this device' });
    const { rerender } = render(<ChatInput {...props} />);
    expect(button()).toBeNull();
    rerender(<ChatInput {...props} onFindPassage={search} message=" " />);
    expect(button()).toBeNull();
    rerender(<ChatInput {...props} onFindPassage={search} isLoading />);
    expect(button()).toBeNull();
    rerender(<ChatInput {...props} onFindPassage={search} />);
    fireEvent.click(button()!);
    expect(search).toHaveBeenCalledTimes(1);
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('describes the empty chat input with its source count without changing the accessible name', () => {
    const { rerender } = render(<ChatInput {...defaultProps} sourceCount={5} />);
    const input = screen.getByRole('textbox', { name: 'Chat message' });
    expect(screen.getByText('5 sources')).toBeInTheDocument();
    expect(input).toHaveAccessibleDescription('5 sources');

    rerender(<ChatInput {...defaultProps} sourceCount={5} message="Why?" />);
    expect(input).not.toHaveAttribute('aria-describedby');
    expect(input).toHaveAccessibleName('Chat message');
  });

  it('displays singular source when count is 1', () => {
    render(<ChatInput {...defaultProps} sourceCount={1} />);
    expect(screen.getByText('1 source')).toBeInTheDocument();
  });

  it('calls onMessageChange when input value changes', async () => {
    const user = userEvent.setup();
    render(<ChatInput {...defaultProps} />);
    
    const input = screen.getByPlaceholderText('Start typing...');
    await user.type(input, 'Hello');
    
    expect(mockOnMessageChange).toHaveBeenCalled();
  });

  it('calls onSend when send button is clicked', async () => {
    const user = userEvent.setup();
    render(<ChatInput {...defaultProps} message="Hello" />);
    
    const sendButton = screen.getByRole('button', { name: 'Send message' });
    await user.click(sendButton);
    
    expect(mockOnSend).toHaveBeenCalled();
  });

  it('calls onSend when Enter key is pressed', async () => {
    const user = userEvent.setup();
    render(<ChatInput {...defaultProps} message="Hello" />);
    
    const input = screen.getByPlaceholderText('Start typing...');
    await user.type(input, '{Enter}');
    
    expect(mockOnSend).toHaveBeenCalled();
  });

  it('disables send button when message is empty', () => {
    render(<ChatInput {...defaultProps} message="" />);
    
    const sendButton = screen.getByRole('button', { name: 'Send message' });
    expect(sendButton).toBeDisabled();
  });

  it('keeps an IME composition confirmation from sending the draft', () => {
    render(<ChatInput {...defaultProps} message="学習" />);
    const input = screen.getByRole('textbox', { name: 'Chat message' });

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(mockOnSend).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(mockOnSend).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter', isComposing: false });
    expect(mockOnSend).toHaveBeenCalledTimes(1);
  });

  it('disables send button when disabled prop is true', () => {
    render(<ChatInput {...defaultProps} message="Hello" disabled={true} />);
    
    const sendButton = screen.getByRole('button', { name: 'Send message' });
    expect(sendButton).toBeDisabled();
  });

  it('disables send button when isLoading is true', () => {
    render(<ChatInput {...defaultProps} message="Hello" isLoading={true} />);
    
    const sendButton = screen.getByRole('button', { name: 'Send message' });
    expect(sendButton).toBeDisabled();
  });

  it('disables input when disabled prop is true', () => {
    render(<ChatInput {...defaultProps} disabled={true} />);
    
    const input = screen.getByPlaceholderText('Start typing...');
    expect(input).toBeDisabled();
  });

  it('wraps suggested questions so each label is readable', () => {
    const questions = ['What is AI?', 'How does ML work?', 'What is deep learning?'];
    render(
      <ChatInput
        {...defaultProps}
        exampleQuestions={questions}
      />
    );

    questions.forEach((question) => {
      expect(screen.getByText(question)).toBeInTheDocument();
    });

    const firstPrompt = screen.getByRole('button', { name: 'Suggested question: What is AI?' });
    expect(firstPrompt).not.toHaveAccessibleDescription();
    expect(firstPrompt).not.toHaveAttribute('title');
    expect(firstPrompt).toHaveClass('whitespace-normal', 'break-words', 'leading-snug');
    expect(screen.getByRole('region', { name: 'Suggested learning questions' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Suggested learning questions' })).toHaveClass('flex-wrap');
  });

  it('calls onExampleQuestionClick when example question is clicked', async () => {
    const user = userEvent.setup();
    const questions = ['What is AI?'];
    render(
      <ChatInput
        {...defaultProps}
        exampleQuestions={questions}
      />
    );

    const questionButton = screen.getByText('What is AI?');
    await user.click(questionButton);

    expect(mockOnExampleQuestionClick).toHaveBeenCalledWith('What is AI?');
  });

  it('shows a short practice label while sending the complete study prompt', async () => {
    const user = userEvent.setup();
    const practicePrompt = CHAT_FOLLOW_UP_PROMPTS[3];
    render(<ChatInput {...defaultProps} exampleQuestions={[practicePrompt]} />);

    const practiceButton = screen.getByRole('button', { name: 'Suggested question: Test my understanding' });
    expect(practiceButton).toHaveTextContent('Test my understanding');
    expect(practiceButton).not.toHaveAccessibleDescription();
    expect(practiceButton).not.toHaveAttribute('title');
    await user.click(practiceButton);

    expect(mockOnExampleQuestionClick).toHaveBeenCalledWith(practicePrompt);
  });

  it('keeps audiobook follow-up requests chapter-aware when using short labels', async () => {
    const user = userEvent.setup();
    const chapterPrompt = 'Ask me one question to check my understanding of “Book I”.';
    render(<ChatInput {...defaultProps} exampleQuestions={[chapterPrompt]} />);

    const chapterButton = screen.getByRole('button', { name: 'Suggested question: Test this chapter' });
    expect(chapterButton).not.toHaveAccessibleDescription();
    expect(chapterButton).not.toHaveAttribute('title');
    await user.click(chapterButton);

    expect(mockOnExampleQuestionClick).toHaveBeenCalledWith(chapterPrompt);
  });

  it('does not render example questions when disabled', () => {
    const questions = ['What is AI?'];
    render(
      <ChatInput
        {...defaultProps}
        disabled={true}
        exampleQuestions={questions}
      />
    );

    // Questions should not be visible when disabled
    const questionButton = screen.queryByText('What is AI?');
    expect(questionButton).not.toBeInTheDocument();
  });

  it('shows loading spinner when isLoading is true', () => {
    const { container } = render(
      <ChatInput {...defaultProps} isLoading={true} />
    );

    const spinner = container.querySelector('.animate-spin');
    expect(spinner).toBeInTheDocument();
  });

  it('uses custom placeholder text', () => {
    render(
      <ChatInput
        {...defaultProps}
        placeholder="Custom placeholder"
      />
    );

    expect(screen.getByPlaceholderText('Custom placeholder')).toBeInTheDocument();
  });
});
