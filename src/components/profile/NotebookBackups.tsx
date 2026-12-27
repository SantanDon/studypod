import { useRef, useState } from 'react';
import { Download, Headphones, Upload } from 'lucide-react';
import { useAuthState } from '@/hooks/useAuthState';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { exportAccountNotebooks } from '@/lib/storage/accountNotebookExport';
import { exportGuestNotebooks, restoreGuestNotebooks } from '@/lib/storage/guestNotebookBackup';
import { GuestNotebookCopy } from './GuestNotebookCopy';

export function NotebookBackups() {
  const { isGuest, user, authMethod } = useAuthState();
  const { toast } = useToast();
  const restoreInput = useRef<HTMLInputElement>(null);
  const [exporting, setExporting] = useState(false);

  const handleExportData = async () => {
    if (exporting || authMethod === 'encryption') return;
    setExporting(true);
    try {
      const data = isGuest ? exportGuestNotebooks() : await exportAccountNotebooks(user?.id ?? '');
      if (!data.notebooks.length) {
        toast({ title: 'No notebooks to download', description: isGuest
          ? 'This browser has no guest notebooks.' : 'This account has no notebooks on this server.' });
        return;
      }
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `studypod-${isGuest ? 'guest' : 'account'}-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast({ title: 'Notebook download started', description: 'Download recordings separately in Studio.' });
    } catch (error) {
      if (isGuest && error instanceof Error && error.message.startsWith('There are no guest notebooks')) {
        toast({ title: 'No notebooks to download', description: error.message });
        return;
      }
      toast({ title: 'Could not download notebooks', variant: 'destructive',
        description: isGuest ? 'Check that this browser can access your guest notebooks.' : 'Check your connection and sign in again.' });
    } finally {
      setExporting(false);
    }
  };

  const handleImportData = async (file?: File) => {
    if (!isGuest || !file) return;
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Choose a guest backup up to 10 MB.');
      const restored = restoreGuestNotebooks(await file.text(), count =>
        window.confirm(`Restore ${count} guest notebook${count === 1 ? '' : 's'} on this device? Only continue if you trust this file.`));
      if (restored) window.location.reload();
    } catch (error) {
      toast({ title: 'Could not restore guest notebooks', variant: 'destructive',
        description: error instanceof Error ? error.message : 'Choose a StudyPod guest backup.' });
    }
  };

  return (
    <div className="space-y-4">
      {authMethod === 'encryption' && (
        <p className="text-sm text-muted-foreground">Notebook downloads are unavailable for PIN and passphrase sessions.</p>
      )}
      {authMethod !== 'encryption' && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {isGuest
              ? 'Only guest notebooks in this browser are included.'
              : 'Only notebooks in this account on this server are included. This file cannot be imported into an account.'}
            {' '}Audio is excluded.
          </p>
          <Button disabled={exporting} onClick={handleExportData} className="h-auto w-full min-h-11 whitespace-normal">
            <Download aria-hidden="true" className="mr-2 h-4 w-4 shrink-0" />
            {exporting ? 'Preparing download…' : isGuest ? 'Download guest notebooks' : 'Download account notebooks'}
          </Button>
        </div>
      )}
      <div className="flex items-start gap-3 rounded-lg bg-muted p-3 text-sm">
        <Headphones className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div>
          <p className="font-medium">Save audio separately</p>
          <p className="mt-1 text-muted-foreground">Open a notebook, select a recording in Studio and choose Download.</p>
        </div>
      </div>
      {!isGuest && (
        <p className="text-sm text-muted-foreground">Guest notebooks stay in this browser. Sign out and continue as a guest to open them.</p>
      )}
      {!isGuest && authMethod === 'legacy' && user?.id && user.id !== 'unknown' && (
        <GuestNotebookCopy key={user.id} account={user} />
      )}
      {isGuest && authMethod !== 'encryption' && (
        <div className="space-y-3 border-t pt-4">
          <p className="text-sm text-muted-foreground">Restore a trusted guest file into an empty browser library. Existing notebooks and usage limits stay protected.</p>
          <input type="file" ref={restoreInput} accept=".json,application/json" hidden
            onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              void handleImportData(file);
            }} />
          <Button variant="outline" className="h-auto w-full min-h-11 whitespace-normal"
            onClick={() => restoreInput.current?.click()}>
            <Upload className="mr-2 h-4 w-4 shrink-0" aria-hidden="true" />
            Restore guest notebooks
          </Button>
        </div>
      )}
    </div>
  );
}
