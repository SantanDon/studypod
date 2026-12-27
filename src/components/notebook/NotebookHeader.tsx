import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useNavigate } from 'react-router-dom';
import { useNotebookUpdate } from '@/hooks/useNotebookUpdate';
import { useNotebooks } from '@/hooks/useNotebooks';
import { useSources } from '@/hooks/useSources';
import { useNotes } from '@/hooks/useNotes';
import Logo from '@/components/ui/Logo';
import { ProfileMenu } from '@/components/profile/ProfileMenu';
import ExportDialog from './ExportDialog';
import { useChatMessages } from '@/hooks/useChatMessages';
import { LocalNotebook } from '@/services/localStorageService';
import { ChatMessage } from '@/lib/export/markdownExporter';
import { Download } from 'lucide-react';
import { formatDisplayTitle } from '@/lib/utils/displayTitle';

interface NotebookHeaderProps {
  title: string;
  notebookId?: string;
}

const NotebookHeader = ({ title, notebookId }: NotebookHeaderProps) => {
  const navigate = useNavigate();
  const displayTitle = formatDisplayTitle(title, 'Untitled notebook');
  const [isEditing, setIsEditing] = useState(false);
  const titleButtonRef = useRef<HTMLButtonElement>(null);
  const [editedTitle, setEditedTitle] = useState(displayTitle);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const { updateNotebook, isUpdating } = useNotebookUpdate();
  const { notebooks } = useNotebooks();
  const { sources } = useSources(notebookId);
  const { notes } = useNotes(notebookId);
  const { messages: rawMessages } = useChatMessages(notebookId);

  const notebook = notebooks?.find((n: { id: string }) => n.id === notebookId);

  useEffect(() => {
    if (!isEditing) setEditedTitle(displayTitle);
  }, [displayTitle, isEditing]);

  // Map EnhancedChatMessage[] → ChatMessage[] for the markdown exporter.
  // Each stored record has { message: { type: "human"|"ai", content: string | { segments, citations } } }
  const chatHistory = useMemo<ChatMessage[]>(() => {
    if (!rawMessages) return [];
    return rawMessages.map((msg) => {
      const role = msg.message.type === 'human' ? 'user' : 'assistant';
      const raw = msg.message.content;
      let content: string;
      if (typeof raw === 'string') {
        content = raw;
      } else if (raw && typeof raw === 'object' && 'segments' in raw) {
        // Segment-based content: join text segments
        content = (raw.segments as Array<{ text?: string }>)
          .map((seg) => seg.text ?? '')
          .join('');
      } else {
        content = JSON.stringify(raw);
      }
      return { role, content };
    });
  }, [rawMessages]);

  const handleTitleClick = () => {
    if (notebookId) {
      setIsEditing(true);
      setEditedTitle(displayTitle);
    }
  };

  const handleTitleSubmit = () => {
    const normalizedTitle = formatDisplayTitle(editedTitle, 'Untitled notebook');
    if (notebookId && normalizedTitle !== displayTitle) {
      updateNotebook({
        id: notebookId,
        updates: { title: normalizedTitle }
      });
    }
    setIsEditing(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleTitleSubmit();
      requestAnimationFrame(() => titleButtonRef.current?.focus());
    } else if (e.key === 'Escape') {
      setEditedTitle(displayTitle);
      setIsEditing(false);
      requestAnimationFrame(() => titleButtonRef.current?.focus());
    }
  };

  const handleBlur = () => {
    handleTitleSubmit();
  };

  const handleIconClick = () => {
    navigate('/');
  };

  return (
    <>
      <header>
        <h1 className="sr-only" aria-label={displayTitle} />
        <div data-notebook-tools className="bg-background border-b border-border px-[8px] sm:px-6 py-[8px] sm:py-4">
      <div className="flex items-center justify-between gap-[4px] sm:gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-[4px] sm:gap-2">
          <button
            type="button"
            onClick={handleIconClick}
            aria-label="Back to notebooks"
            className="hover:bg-accent rounded transition-colors p-[6px] sm:p-1 shrink-0"
            data-testid="nav-home"
          >
            <Logo className="max-sm:max-w-[32px] max-sm:max-h-[32px]" />
          </button>
          {isEditing ? (
            <Input
              value={editedTitle}
              aria-label="Notebook title"
              onChange={(e) => setEditedTitle(e.target.value)}
              onKeyDown={handleKeyDown}
              onBlur={handleBlur}
              className="text-base sm:text-lg font-medium text-foreground border-none shadow-none p-0 h-auto focus-visible:ring-0 min-w-0 w-full bg-transparent"
              autoFocus
              disabled={isUpdating}
            />
          ) : (
            <button
              ref={titleButtonRef}
              type="button"
              className="min-w-0 min-h-[44px] text-left text-sm min-[360px]:text-base sm:text-lg font-medium text-foreground hover:bg-accent rounded px-[4px] sm:px-2 py-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
              onClick={handleTitleClick}
              disabled={!notebookId}
              aria-label={`Edit notebook title: ${displayTitle}`}
              title={displayTitle}
            >
              <span className="line-clamp-3 [overflow-wrap:anywhere] sm:block sm:truncate">{displayTitle}</span>
            </button>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-[4px] sm:gap-4">
          {notebook && (
            <Button
              variant="outline"
              size="sm"
              aria-label="Export notebook"
              className="max-sm:h-[44px] max-sm:w-[44px] max-sm:p-0"
              onClick={() => setIsExportOpen(true)}
            >
              <Download className="h-4 w-4 max-sm:max-w-[24px] max-sm:max-h-[24px] sm:mr-2" />
              <span className="hidden sm:inline">Export</span>
            </Button>
          )}
          <ProfileMenu />
        </div>
      </div>
      
      {notebook && (
        <ExportDialog
          notebook={notebook as LocalNotebook}
          sources={sources || []}
          notes={notes || []}
          chatHistory={chatHistory}
          isOpen={isExportOpen}
          onClose={() => setIsExportOpen(false)}
        />
      )}
        </div>
      </header>
    </>
  );
};

export default NotebookHeader;
