import { Button } from '@/components/ui/button';
import { FileText, CheckSquare } from 'lucide-react';
import { useNotes } from '@/hooks/useNotes';
import { useTasks } from '@/hooks/useTasks';
import { toast } from 'sonner';
import type { EnhancedChatMessage } from '@/types/message';
import { formatDisplayTitle } from '@/lib/utils/displayTitle';

interface CaptureButtonsProps {
  content: EnhancedChatMessage['message']['content'];
  notebookId?: string;
}

const CaptureButtons = ({ content, notebookId }: CaptureButtonsProps) => {
  const { createNoteAsync, isCreating: isSavingNote } = useNotes(notebookId);
  const { createTaskAsync, isCreating: isSavingTask, ready, isAuthenticated } = useTasks(notebookId);
  const plainText = typeof content === 'string'
    ? content
    : content.segments.map((segment) => segment.text).join('\n');

  const handleSaveToNote = async () => {
    if (!notebookId) return;
    const firstLine = plainText.split('\n')[0] || 'Captured insight';
    const title = formatDisplayTitle(firstLine, 'Captured insight');
    try {
      await createNoteAsync({ title, content: plainText, source_type: 'ai_response' });
      toast.success('Saved as a note');
    } catch {
      toast.error('Could not save this response as a note');
    }
  };

  const handleSaveToTask = async () => {
    if (!notebookId || !ready || !isAuthenticated) return;
    try {
      await createTaskAsync({ content: plainText, priority: 'medium' });
      toast.success('Saved as a task');
    } catch {
      toast.error('Could not save this response as a task');
    }
  };

  if (!notebookId || !ready) return null;

  const actionStyle = 'h-11 gap-1.5 rounded-md px-2.5 text-sm text-muted-foreground hover:text-foreground';

  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button
        variant="ghost"
        size="sm"
        onClick={handleSaveToNote}
        disabled={isSavingNote}
        className={actionStyle}
        title="Save response as note"
        aria-label="Save response as note"
      >
        <FileText aria-hidden="true" className="h-4 w-4" />
        {isSavingNote ? 'Saving…' : 'Save as note'}
      </Button>
      {isAuthenticated && (
        <Button
          variant="ghost"
          size="sm"
          onClick={handleSaveToTask}
          disabled={isSavingTask}
          className={actionStyle}
          title="Save response as task"
          aria-label="Save response as task"
        >
          <CheckSquare aria-hidden="true" className="h-4 w-4" />
          {isSavingTask ? 'Saving…' : 'Save as task'}
        </Button>
      )}
    </div>
  );
};

export default CaptureButtons;
