import { createContext, lazy, Suspense, useCallback, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import ErrorBoundary from '@/components/ErrorBoundary';

const AudiobookView = lazy(() => import('./AudiobookView'));
type Workspace = 'studio' | 'audiobook';
export const BookWorkspace = createContext<{
  active: Workspace;
  select: (workspace: Workspace) => void;
  attach: (slot: HTMLDivElement | null) => void;
} | null>(null);

// Desktop panels and mobile tabs remount at the breakpoint. Move the same
// book editor between slots so an import, selection or recording survives.
export function NotebookBookWorkspace({ notebookId, children }: {
  notebookId: string;
  children: ReactNode;
}) {
  const [active, select] = useState<Workspace>('studio');
  const [host] = useState(() => {
    const node = document.createElement('div');
    node.className = 'h-full w-full';
    return node;
  });
  const previousFocus = useRef<HTMLElement | null>(null);
  const attach = useCallback((slot: HTMLDivElement | null) => {
    if (!slot) {
      const focused = document.activeElement;
      previousFocus.current = focused instanceof HTMLElement && host.contains(focused) ? focused : null;
      host.remove();
      return;
    }
    slot.appendChild(host);
    if (document.activeElement === document.body && previousFocus.current?.isConnected) {
      previousFocus.current.focus({ preventScroll: true });
    }
    previousFocus.current = null;
  }, [host]);

  return (
    <BookWorkspace.Provider value={{ active, select, attach }}>
      {children}
      {active === 'audiobook' && createPortal(
        <ErrorBoundary variant="component" title="Audiobook error" showHomeButton={false}>
          <Suspense fallback={<p role="status" className="p-4 text-sm">Loading audiobook studio…</p>}>
            <AudiobookView notebookId={notebookId} onClose={() => select('studio')} />
          </Suspense>
        </ErrorBoundary>,
        host,
      )}
    </BookWorkspace.Provider>
  );
}
