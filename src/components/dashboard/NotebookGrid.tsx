import { CheckIcon, ChevronDownIcon, ListChecksIcon, XIcon } from 'lucide-react';
import React, { useState, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import NotebookCard from './NotebookCard';
import { useNotebooks } from '@/hooks/useNotebooks';
import { useNavigate } from 'react-router-dom';
import { useGuest } from '@/hooks/useGuest';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useToast } from "@/hooks/use-toast";
import { useNotebookBatchDelete } from '@/hooks/useNotebookBatchDelete';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

const NotebookGrid = () => {
  const [sortBy, setSortBy] = useState('Most recent');
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  
  const {
    notebooks,
    isLoading,
    createNotebook,
    isCreating,
    joinNotebookAsync,
    isJoining
  } = useNotebooks();
  
  const { deleteMultiple, isDeleting: isBatchDeleting } = useNotebookBatchDelete();
  const navigate = useNavigate();
  const { canCreateNotebook, showAuthPrompt, isGuest } = useGuest();
  const { toast } = useToast();

  const [isJoinOpen, setIsJoinOpen] = useState(false);
  const [joinCodeInput, setJoinCodeInput] = useState('');

  const sortedNotebooks = useMemo(() => {
    if (!notebooks) return [];
    
    const sorted = [...notebooks];
    
    if (sortBy === 'Most recent') {
      return sorted.sort((a, b) => {
        const dateA = a.updated_at ? new Date(a.updated_at).getTime() : 0;
        const dateB = b.updated_at ? new Date(b.updated_at).getTime() : 0;
        return dateB - dateA;
      });
    } else if (sortBy === 'Title') {
      return sorted.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    }
    
    return sorted;
  }, [notebooks, sortBy]);

  const toggleSelection = (id: string) => {
    setSelectedIds(prev => 
      prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]
    );
  };

  const handleBatchDelete = async () => {
    if (selectedIds.length === 0) return;
    
    if (window.confirm(`Are you sure you want to delete ${selectedIds.length} notebooks?`)) {
      deleteMultiple(selectedIds, {
        onSuccess: () => {
          setSelectedIds([]);
          setIsSelectionMode(false);
        }
      });
    }
  };

  const handleCreateNotebook = () => {
    // Check guest limit
    if (isGuest && !canCreateNotebook) {
      showAuthPrompt('create notebook');
      return;
    }

    createNotebook({
      title: 'Untitled notebook',
      description: ''
    }, {
      onSuccess: data => {
        console.log('Navigating to notebook:', data.id);
        navigate(`/notebook/${data.id}`);
      },
      onError: error => {
        console.error('Failed to create notebook:', error);
        toast({
          title: "Error creating notebook",
          description: error instanceof Error ? error.message : "Unknown error",
          variant: "destructive",
        });
      }
    });
  };

  const handleJoinNotebook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCodeInput.trim()) return;

    try {
      const data = await joinNotebookAsync(joinCodeInput.trim());
      toast({
        title: "Joined notebook!",
        description: `Successfully joined "${data.title || 'shared notebook'}"`,
      });
      setIsJoinOpen(false);
      setJoinCodeInput('');
      navigate(`/notebook/${data.id}`);
    } catch (err: unknown) {
      console.error(err);
      toast({
        title: "Failed to join",
        description: err instanceof Error ? err.message : "Invalid or expired join code",
        variant: "destructive",
      });
    }
  };

  const handleNotebookClick = (notebookId: string) => {
    if (isSelectionMode) {
      toggleSelection(notebookId);
      return;
    }

    navigate(`/notebook/${notebookId}`);
  };

  if (isLoading) {
    return <div className="text-center py-16">
        <p className="text-gray-600">Loading notebooks...</p>
      </div>;
  }

  const showBulkActions = isSelectionMode && selectedIds.length > 0;

  return <div className="relative">
      <div className={`mb-4 grid items-center gap-2 sm:mb-5 sm:flex sm:justify-between ${isGuest || isSelectionMode ? 'grid-cols-[auto_auto_auto]' : 'grid-cols-2'}`}>
        <div className="contents sm:flex sm:items-center sm:gap-2">
          {!isSelectionMode ? (
            <>
              <Button className="min-h-11 rounded-lg bg-indigo-700 px-2 text-white hover:bg-indigo-800 sm:px-5" onClick={handleCreateNotebook} disabled={isCreating}>
                {isCreating ? 'Creating...' : '+ Create new'}
              </Button>
              {!isGuest && (
                <Button variant="outline" className="min-h-11 rounded-lg px-2 sm:px-5" onClick={() => setIsJoinOpen(true)} disabled={isJoining}>
                  Join notebook
                </Button>
              )}
            </>
          ) : (
            <span role="status" className="text-sm font-medium text-foreground">{selectedIds.length} selected</span>
          )}
        </div>

        <div className="contents sm:flex sm:items-center sm:gap-2">
          <Button
            variant="outline"
            className="min-h-11 rounded-lg px-2 sm:px-4"
            onClick={() => {
              setIsSelectionMode(!isSelectionMode);
              if (isSelectionMode) setSelectedIds([]);
            }}
          >
            {isSelectionMode ? <XIcon aria-hidden="true" size="1em" className="hidden sm:inline" /> : <ListChecksIcon aria-hidden="true" size="1em" className="hidden sm:inline" />}
            {isSelectionMode ? 'Cancel' : 'Select'}
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" aria-label={`Sort notebooks: ${sortBy}`} className="min-h-11 gap-1 rounded-lg px-2 sm:gap-2 sm:px-3">
                {sortBy}
                <ChevronDownIcon aria-hidden="true" size="1em" className="text-xs text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onClick={() => setSortBy('Most recent')} className="flex min-h-11 items-center justify-between">
                Most recent
                {sortBy === 'Most recent' && <CheckIcon aria-hidden="true" className="h-4 w-4" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortBy('Title')} className="flex min-h-11 items-center justify-between">
                Title
                {sortBy === 'Title' && <CheckIcon aria-hidden="true" className="h-4 w-4" />}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className={`grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 ${showBulkActions ? 'pb-36 sm:pb-24' : ''}`}>
        {sortedNotebooks.map(notebook => (
          <div key={notebook.id} className="relative group">
            <button type="button" onClick={() => handleNotebookClick(notebook.id)} aria-label={`${isSelectionMode ? 'Select' : 'Open'} ${notebook.title || 'Untitled'}`} aria-pressed={isSelectionMode ? selectedIds.includes(notebook.id) : undefined} className="absolute inset-0 z-10 w-full rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2" />
            <NotebookCard notebook={{
              id: notebook.id,
              title: notebook.title || 'Untitled',
              date: notebook.updated_at ? new Date(notebook.updated_at).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric'
              }) : 'No date',
              sources: notebook.sources?.[0]?.count || 0,
              icon: notebook.icon || '📝',
              color: notebook.color || 'bg-gray-100',
              joinCode: notebook.joinCode || notebook.join_code
            }}
            isSelectionMode={isSelectionMode} />
            
            {isSelectionMode && (
              <div className="absolute inset-0 bg-blue-500/10 rounded-lg pointer-events-none border-2 border-transparent transition-all group-hover:border-blue-400">
                <div className={`absolute top-3 left-3 w-6 h-6 rounded-full border-2 flex items-center justify-center transition-colors ${
                  selectedIds.includes(notebook.id) 
                    ? 'bg-blue-600 border-blue-600' 
                    : 'bg-white border-gray-300'
                }`}>
                  {selectedIds.includes(notebook.id) && (
                    <CheckIcon aria-hidden="true" size="1em" className="text-white text-xs" />
                  )}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {showBulkActions && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 w-[calc(100%-2rem)] max-w-xl bg-card border shadow-2xl rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 z-50 animate-in fade-in slide-in-from-bottom-4 duration-300">
          <div className="flex flex-col">
            <span className="text-sm font-semibold text-foreground">{selectedIds.length} {selectedIds.length === 1 ? 'notebook' : 'notebooks'} selected</span>
            <span className="text-sm text-muted-foreground">Deleting also removes all contents.</span>
          </div>
          <Button
            variant="destructive"
            className="min-h-11 rounded-xl px-6 font-semibold"
            onClick={handleBatchDelete}
            disabled={isBatchDeleting}
          >
            {isBatchDeleting ? 'Deleting...' : 'Delete Permanently'}
          </Button>
        </div>
      )}

      <Dialog open={isJoinOpen} onOpenChange={setIsJoinOpen}>
        <DialogContent className="sm:max-w-md bg-white dark:bg-card border border-border rounded-2xl shadow-xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-medium text-foreground">Join shared notebook</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              Enter the 6-character shared join code to access your teammate's research package.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleJoinNotebook} className="space-y-4 pt-2">
            <label htmlFor="join-code" className="block text-sm font-medium">Join code</label>
            <Input
              id="join-code"
              placeholder="e.g. A4K9B2"
              value={joinCodeInput}
              onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
              maxLength={6}
              className="font-mono text-center text-lg tracking-widest uppercase h-12 rounded-xl"
              disabled={isJoining}
              autoFocus
            />
            <div className="flex justify-end space-x-3">
              <Button type="button" variant="ghost" onClick={() => setIsJoinOpen(false)} disabled={isJoining} className="rounded-xl">
                Cancel
              </Button>
              <Button type="submit" disabled={isJoining || joinCodeInput.length < 6} className="bg-black hover:bg-gray-800 text-white rounded-xl px-6">
                {isJoining ? 'Joining...' : 'Join'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>;
};

export default NotebookGrid;
