import React, { useState } from 'react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { useNotebookDelete } from '@/hooks/useNotebookDelete';
import { useToast } from '@/hooks/use-toast';
import { Share2, Trash2 } from 'lucide-react';
import { formatDisplayTitle } from '@/lib/utils/displayTitle';

interface NotebookCardProps {
  notebook: {
    id: string;
    title: string;
    date: string;
    sources: number;
    icon: string;
    color: string;
    hasCollaborators?: boolean;
    joinCode?: string;
  };
  isSelectionMode?: boolean;
}

const NotebookCard = ({
  notebook,
  isSelectionMode = false
}: NotebookCardProps) => {
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const {
    deleteNotebook,
    isDeleting
  } = useNotebookDelete();
  const { toast } = useToast();
  const displayTitle = formatDisplayTitle(notebook.title, 'Untitled notebook');

  const handleShareClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (notebook.joinCode) {
      try {
        await navigator.clipboard.writeText(notebook.joinCode);
        toast({ title: "Join code copied", description: "Share it only with people you want to invite." });
      } catch {
        toast({ title: "Couldn’t copy the join code", description: "Allow clipboard access and try again.", variant: "destructive" });
      }
    }
  };

  const handleDeleteClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setShowDeleteDialog(true);
  };

  const handleConfirmDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    deleteNotebook(notebook.id);
    setShowDeleteDialog(false);
  };

  return <div 
      className="rounded-xl border border-border bg-card p-4 group-hover:border-muted-foreground/40 group-hover:shadow-sm motion-safe:transition-shadow cursor-pointer relative min-h-40 h-full flex flex-col"
    >
      {!isSelectionMode && (
        <div className="absolute z-20 top-2 right-2 flex items-center space-x-1" data-delete-action="true">
          {notebook.joinCode && (
            <button type="button" onClick={handleShareClick} className="grid size-11 place-items-center hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground transition-colors focus-visible:ring-2 focus-visible:ring-primary" title="Copy join code" aria-label={`Copy join code for ${displayTitle}`} data-delete-action="true">
              <Share2 className="h-4 w-4" />
            </button>
          )}
          <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
            <AlertDialogTrigger asChild>
              <button type="button" onClick={handleDeleteClick} className="grid size-11 place-items-center hover:bg-destructive/10 rounded-lg text-muted-foreground hover:text-destructive transition-colors focus-visible:ring-2 focus-visible:ring-primary delete-button" disabled={isDeleting} data-delete-action="true" aria-label={`Delete ${displayTitle}`}>
                <Trash2 className="h-4 w-4" />
              </button>
            </AlertDialogTrigger>
            <AlertDialogContent onClick={event => event.stopPropagation()}>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete this notebook?</AlertDialogTitle>
                <AlertDialogDescription>
                  You're about to delete this notebook and all of its content. This cannot be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={handleConfirmDelete} className="bg-blue-600 hover:bg-blue-700" disabled={isDeleting}>
                  {isDeleting ? 'Deleting...' : 'Delete'}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      )}
      
      <div className="w-10 h-10 rounded-lg flex items-center justify-center mb-3">
        <span className="text-2xl">{notebook.icon}</span>
      </div>
      
      <h3 className="text-foreground mb-2 pr-6 line-clamp-2 text-lg font-medium flex-grow leading-snug">
        {displayTitle}
      </h3>
      
      <div className="flex items-center justify-between text-sm text-foreground/75 mt-auto">
        <span>{notebook.date} • {notebook.sources} source{notebook.sources !== 1 ? 's' : ''}</span>
      </div>
    </div>;
};

export default NotebookCard;
