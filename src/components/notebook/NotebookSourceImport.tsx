import { useCallback, useState, type ReactNode } from 'react';
import { useSourceOwner } from '@/hooks/useSourceOwner';
import AddSourcesDialog from './AddSourcesDialog';
import { SourceImportContext } from './sourceImportContext';

type Props = { notebookId?: string; children: ReactNode };

export function NotebookSourceImport(props: Props) {
  const { owner } = useSourceOwner();
  return <ImportSession key={JSON.stringify([props.notebookId, owner?.kind, owner?.id])} {...props} />;
}

function ImportSession({ notebookId, children }: Props) {
  // Mount on first use. Closing the dialog or switching mobile tabs must
  // leave the upload callbacks alive until this owner leaves the notebook.
  const [open, setOpen] = useState<boolean | undefined>(undefined);
  const start = useCallback(() => setOpen(true), []);
  return (
    <SourceImportContext.Provider value={start}>
      {children}
      {open !== undefined && (
        <AddSourcesDialog open={open} onOpenChange={setOpen} notebookId={notebookId} />
      )}
    </SourceImportContext.Provider>
  );
}
