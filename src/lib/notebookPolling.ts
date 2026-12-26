// Mutations already refresh their queries. Poll only for changes on other devices.
const active = new Set(['pending', 'uploading', 'extracting', 'processing', 'indexing']);

export function notebookPollInterval(
  signedIn: boolean,
  status: string,
  sources?: readonly { processing_status?: string | null }[],
): number | false {
  if (!signedIn || status !== 'success') return false;
  return sources?.some(source => active.has(source.processing_status ?? '')) ? 5_000 : 120_000;
}
