import { useLayoutEffect, useState } from 'react';

// The mobile and desktop trees own separate source dialogs. Keep the current
// tree mounted until the last open dialog closes so drafts and workers survive.
export function useNotebookLayout(desktop: boolean) {
  const [layout, setLayout] = useState(desktop);
  useLayoutEffect(() => {
    if (desktop === layout) return;
    const dialogOpen = () => document.querySelector('[role="dialog"][data-state="open"]');
    if (!dialogOpen()) {
      setLayout(desktop);
      return;
    }
    const observer = new MutationObserver(() => {
      if (!dialogOpen()) {
        observer.disconnect();
        setLayout(desktop);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['data-state'] });
    return () => observer.disconnect();
  }, [desktop, layout]);
  return layout;
}
