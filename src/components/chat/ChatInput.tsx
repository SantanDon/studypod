import React, { useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { Loader2, Send } from 'lucide-react';

/**
 * ChatInput Component
 * 
 * Handles user input for chat messages with send button and suggested questions.
 * 
 * @component
 * @example
 * ```tsx
 * <ChatInput
 *   message={message}
 *   onMessageChange={setMessage}
 *   onSend={handleSend}
 *   disabled={isChatDisabled}
 *   isLoading={isSending}
 *   sourceCount={3}
 *   exampleQuestions={questions}
 *   onExampleQuestionClick={handleQuestion}
 * />
 * ```
 */
interface ChatInputProps {
  message: string;
  onMessageChange: (message: string) => void;
  onSend: () => void;
  onFindPassage?: () => void;
  disabled: boolean;
  isLoading: boolean;
  sourceCount: number;
  remainingMessages?: number;
  exampleQuestions?: string[];
  onExampleQuestionClick?: (question: string) => void;
  placeholder?: string;
}

const ChatInput: React.FC<ChatInputProps> = ({
  message,
  onMessageChange,
  onSend,
  onFindPassage,
  disabled,
  isLoading,
  sourceCount,
  remainingMessages,
  exampleQuestions = [],
  onExampleQuestionClick,
  placeholder = "Start typing...",
}) => {
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const counterId = React.useId();

  const getExampleQuestionLabel = (question: string) => {
    if (question.startsWith('What evidence from my sources supports')) return 'Show the evidence';
    if (question.startsWith('Explain the key idea more simply')) return 'Explain simply';
    if (question.startsWith('What is uncertain or missing')) return 'What is missing?';
    if (question.startsWith('Help me practise the main idea')) return 'Test my understanding';
    if (question.startsWith('Help me connect ') && question.endsWith(' to the sources in my notebook.')) return 'Connect this chapter';
    if (question.startsWith('What should I focus on in ')) return 'What should I focus on?';
    if (question.startsWith('Ask me one question to check my understanding of ')) return 'Test this chapter';
    if (question.startsWith('What is still unclear about ')) return 'What is still unclear?';
    return question;
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Enter confirms a composed character before it should submit the draft.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !disabled && !isLoading && message.trim()) {
      e.preventDefault();
      onSend();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const items = e.clipboardData.items;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/') || items[i].type.startsWith('video/') || items[i].type.startsWith('audio/')) {
        e.preventDefault();
        toast({
          title: "Attachments not supported",
          description: "This AI model processes text only. Images, video, and audio cannot be read.",
          variant: "destructive",
        });
        return;
      }
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLInputElement>) => {
    const files = e.dataTransfer.files;
    for (let i = 0; i < files.length; i++) {
      if (files[i].type.startsWith('image/') || files[i].type.startsWith('video/') || files[i].type.startsWith('audio/')) {
        e.preventDefault();
        toast({
          title: "Attachments not supported",
          description: "This AI model processes text only. Images, video, and audio cannot be read.",
          variant: "destructive",
        });
        return;
      }
    }
  };

  const shouldShowExamples = !disabled && !isLoading && !message.trim() && exampleQuestions.length > 0;

  return (
    <div className="notebook-composer p-3 sm:px-5 sm:py-4 border-t border-border shrink-0 bg-background">
      <div className="max-w-4xl mx-auto">
        <div className="notebook-input-row flex gap-2 sm:gap-4" data-guest-allowance={remainingMessages != null || undefined}>
          <div className="min-w-0 flex-1 relative">
            <Input
              ref={inputRef}
              aria-label="Chat message"
              aria-describedby={message ? undefined : counterId}
              placeholder={placeholder}
              value={message}
              onChange={(e) => onMessageChange(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              onDrop={handleDrop}
              onDragOver={(e) => e.preventDefault()}
              className={`h-12 rounded-xl bg-muted/35 text-base placeholder-shown:text-ellipsis sm:text-sm ${message ? 'pr-3' : remainingMessages == null ? 'min-[360px]:pr-20' : 'pr-32'}`}
              disabled={disabled || isLoading}
            />
            {!message && (
              <div id={counterId} className="pointer-events-none absolute right-3 top-1/2 transform -translate-y-1/2 text-[13px] text-muted-foreground sm:text-xs">
                {remainingMessages == null
                  ? <span className="max-[360px]:sr-only">{sourceCount} source{sourceCount !== 1 ? 's' : ''}</span>
                  : <span>{remainingMessages} {remainingMessages === 1 ? 'message' : 'messages'} left</span>}
              </div>
            )}
          </div>
          <Button
            className="notebook-send h-12 min-w-12 rounded-xl shrink-0"
            onClick={onSend}
            aria-label="Send message"
            disabled={!message.trim() || disabled || isLoading}
          >
            {isLoading ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="h-4 w-4" aria-hidden="true" />
            )}
          </Button>
        </div>

        {onFindPassage && message.trim() && !disabled && !isLoading && (
          <Button type="button" variant="outline" className="mt-2 min-h-11 w-full text-sm sm:w-auto" onClick={onFindPassage}>
            Find passage on this device
          </Button>
        )}

        {shouldShowExamples && (
          <section aria-label="Suggested learning questions" className="mt-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto p-0.5">
            {exampleQuestions.map((question) => (
              <Button
                key={question}
                variant="outline"
                size="sm"
                aria-label={`Suggested question: ${getExampleQuestionLabel(question)}`}
                title={question}
                className="h-auto min-h-9 max-w-full whitespace-normal break-words rounded-full px-2.5 py-1.5 text-left text-[13px] font-medium leading-snug sm:px-3 sm:text-xs"
                onClick={() => onExampleQuestionClick?.(question)}
              >
                {getExampleQuestionLabel(question)}
              </Button>
            ))}
          </section>
        )}
      </div>
    </div>
  );
};

export default ChatInput;
