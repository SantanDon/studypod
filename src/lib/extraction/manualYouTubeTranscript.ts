import { parseManualYouTubeTranscript } from '../../../backend/src/utils/manualYouTubeTranscript.js';

export function buildManualYouTubeTranscript(content: string, source: { id: string; url: string }) {
  const url = new URL(source.url);
  const routes = url.pathname.split('/');
  const videoId = url.hostname === 'youtu.be'
    ? routes[1]
    : ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)
      ? routes[1] === 'watch' ? url.searchParams.get('v') : ['shorts', 'embed', 'live'].includes(routes[1]) ? routes[2] : null
      : null;
  if (!['http:', 'https:'].includes(url.protocol) || !videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    throw new Error('The original source needs a valid YouTube URL.');
  }
  const transcriptSegments = parseManualYouTubeTranscript(content).map(({ text, offset }) => ({ text, offset, duration: 0 }));
  const hasTimecodes = transcriptSegments.length > 0;
  return {
    url: `https://www.youtube.com/watch?v=${videoId}`,
    metadata: {
      videoId,
      originalYoutubeSourceId: source.id,
      transcriptProvider: 'manual',
      transcriptStatus: 'partial',
      transcriptSegments,
      providerCapabilities: { seekableCitations: hasTimecodes, timestampedSegments: hasTimecodes },
    },
  };
}
