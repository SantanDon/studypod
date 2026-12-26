import { describe, expect, it } from 'vitest';
import { notebookPollInterval } from '@/lib/notebookPolling';

describe('notebook background refresh', () => {
  it('does not poll guests, incomplete initial loads or failed requests', () => {
    expect(notebookPollInterval(false, 'success')).toBe(false);
    expect(notebookPollInterval(true, 'pending')).toBe(false);
    expect(notebookPollInterval(true, 'error')).toBe(false);
  });
  it('only polls rapidly during a source import', () => {
    expect(notebookPollInterval(true, 'success')).toBe(120000);
    for (const processing_status of ['pending', 'uploading', 'extracting', 'processing', 'indexing']) {
      expect(notebookPollInterval(true, 'success', [{ processing_status }])).toBe(5000);
    }
    for (const processing_status of ['ready', 'completed', 'degraded', 'cancelled', 'failed']) {
      expect(notebookPollInterval(true, 'success', [{ processing_status }])).toBe(120000);
    }
  });
});
