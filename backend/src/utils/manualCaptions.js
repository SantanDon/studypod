import { parseSourceMetadata } from './sourceProcessing.js';

export function validateManualCaptions(req, res, next) {
  const metadata = parseSourceMetadata(req.body);
  if (metadata?.transcriptSegments === undefined && metadata?.transcriptProvider !== 'user' &&
      metadata?.transcriptMode !== 'manual' && metadata?.extractedBy !== 'paste') return next();
  const reject = () => res.status(400).json({
    error: 'Use up to 250,000 characters and 5,000 timestamps in chronological order.',
  });
  const { content } = req.body;
  if (content !== undefined && (typeof content !== 'string' || !content.trim() || content.length > 250000)) return reject();
  const segments = metadata.transcriptSegments;
  if (segments === undefined) return next();
  if (!Array.isArray(segments) || segments.length > 5000) return reject();
  let last = 0;
  let size = 0;
  for (const segment of segments) {
    if (!Number.isSafeInteger(segment?.offset) || segment.offset < last ||
        typeof segment.text !== 'string' || !segment.text.trim()) return reject();
    last = segment.offset;
    size += segment.text.length;
    if (size > 250000) return reject();
  }
  return next();
}
