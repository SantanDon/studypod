import type { ChatEvidenceScopeValue } from './ChatEvidenceScope';
import type { AudiobookReadingContext } from '@/stores/audiobookStore';

export const resolveChatSourceIds = ({
  explicitSourceIds,
  chatScope,
  activeSourceId,
  hasExplicitAllScope,
  readingSourceId,
  readingSourceUsable,
}: {
  explicitSourceIds?: string[];
  chatScope: ChatEvidenceScopeValue;
  activeSourceId?: string | null;
  hasExplicitAllScope: boolean;
  readingSourceId?: string | null;
  readingSourceUsable: boolean;
}): string[] | undefined => {
  if (explicitSourceIds) return explicitSourceIds;
  if (chatScope === 'active' && activeSourceId) return [activeSourceId];
  if (hasExplicitAllScope || !readingSourceUsable || !readingSourceId) return undefined;
  return [readingSourceId];
};

export const resolveUsableAudiobookReadingContext = (
  context: AudiobookReadingContext | undefined,
  readingSourceUsable: boolean,
): AudiobookReadingContext | undefined => (
  readingSourceUsable && context?.sourceId ? context : undefined
);
