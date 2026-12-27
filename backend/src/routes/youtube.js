import express from 'express';
import { serverProvidersAllowed } from '../services/serverProviderPolicy.js';
import { AppError } from '../middleware/errorHandler.js';
import { getDatabase, dbHelpers } from '../db/database.js';
import { users } from '../db/schema.js';
import { eq, sql } from 'drizzle-orm';
import { logger } from '../utils/logger.js';
import { authenticateToken, requireScope } from '../middleware/auth.js';
import { v4 as uuidv4 } from 'uuid';
import { fetchSupadataTranscript, isSupadataConfigured, supadataConfig } from '../services/supadataService.js';
import { fetchYtDlpTranscript, isYtDlpFallbackEnabled } from '../services/ytdlpTranscriptService.js';
import {
  assessTranscriptQuality,
  buildYouTubeStructuredContent,
  classifyYouTubeAvailability,
  decodeYouTubeCaptionEntities,
  extractParticipantCandidates,
  extractYouTubeVideoId,
  normalizeTranscriptSegments,
  parseYouTubeChapters,
  recoverYouTubeCaptions,
} from '../services/youtubeUnderstandingService.js';

import { createTransportRecorder, fetchWithTransportTimeout, withYouTubeTimeout } from '../utils/youtubeTransportDiagnostics.js';

const transportRecorder = createTransportRecorder({ emit: record => logger.info(JSON.stringify(record)) });
const router = express.Router();
const YT_FETCH_TIMEOUT = 15000;
const YT_CAPTION_BUDGET = 20000;

function isPlaceholderKey(key) {
  return !key || key.includes('Placeholder') || key.startsWith('AIzaSyA88_') || key.startsWith('AIzaSyB99_') || key.length < 20;
}

function timedTextUrl(baseUrl, videoId) {
  if (typeof baseUrl !== 'string') return null;
  try {
    const url = new URL(baseUrl, 'https://www.youtube.com');
    if (!['https://www.youtube.com', 'https://youtube.com'].includes(url.origin)
      || url.username || url.password || url.pathname !== '/api/timedtext'
      || url.searchParams.getAll('v').length !== 1 || url.searchParams.get('v') !== videoId) return null;
    return url;
  } catch {
    return null;
  }
}

function offeredCaptionTracks(playerData, videoId) {
  const details = playerData?.videoDetails;
  const tracks = playerData?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  if (!Array.isArray(tracks) || (details?.videoId && details.videoId !== videoId)) return [];
  // A missing title can be filled by oEmbed, but never guess the video's identity.
  if (!details?.title && details?.videoId !== videoId) return [];
  return tracks.filter(track => timedTextUrl(track?.baseUrl, videoId));
}

function createCaptionBudget(videoId) {
  const deadline = Date.now() + YT_CAPTION_BUDGET;
  let blocked = false;
  let triedVtt = false;
  const remaining = () => blocked ? 0 : Math.max(0, deadline - Date.now());
  return {
    remaining,
    get blocked() { return blocked; },
    // At most one additional representation across all tracks and player attempts.
    claimVtt(baseUrl) {
      if (triedVtt || !remaining()) return false;
      const params = timedTextUrl(baseUrl, videoId)?.searchParams;
      if (!params || params.getAll('fmt').length > 1
        || ![null, 'json3', 'srv1', 'srv2', 'srv3', 'ttml'].includes(params.get('fmt'))
        || ['sparams', 'lsparams'].some(key => params.getAll(key).some(fields => fields.split(',').includes('fmt')))) return false;
      triedVtt = true;
      return true;
    },
    async pause(ms) {
      const delay = Math.min(ms, remaining());
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    },
    fetch(url, options, format = 'json', timeoutMs = YT_FETCH_TIMEOUT) {
      if (!remaining()) return Promise.resolve({ ok: false, status: 0 });
      // Keep the abort signal active until the entire body has been read.
      return fetchWithTransportTimeout(url, options, Math.min(timeoutMs, remaining()), transportRecorder,
        async (input, init) => {
          const response = await fetch(input, init);
          if (!response.ok) {
            // Respect access and rate limits across all subsequent caption attempts.
            if ([401, 403, 429, 451].includes(response.status)) blocked = true;
            void response.body?.cancel().catch(() => {});
            return response;
          }
          const data = format === 'text' ? await response.text() : await response.json();
          return { ok: true, status: response.status, headers: response.headers, data };
        });
    },
  };
}

async function fetchOEmbedMetadata(videoId, budget) {
  try {
    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const response = await budget.fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
      { headers: { Accept: 'application/json' } },
      'json',
      8000,
    );
    if (!response.ok) return null;
    const data = response.data;
    if (!data?.title) return null;
    return {
      title: data.title,
      author: data.author_name || 'Unknown Channel',
      thumbnail: data.thumbnail_url || null,
      canonicalUrl,
    };
  } catch (error) {
    logger.debug(`[YouTube] oEmbed metadata unavailable for ${videoId}: ${error.message}`);
    return null;
  }
}

// ─── HTML Entity Decoder ─────────────────────────────────────────────────────

function decodeHtmlEntities(text) {
  if (!text) return "";
  return decodeYouTubeCaptionEntities(text)
    .replace(/\n/g, ' ')
    .trim();
}

// ─── XML Captions Parser ─────────────────────────────────────────────────────

function parseXmlCaptions(xmlText) {
  const result = [];
  if (!xmlText) return result;
  
  // Try <text> tags first (srv1/srv2/srv3 formats)
  const textRegex = /<text\s+([^>]*?)>([\s\S]*?)<\/text>/gi;
  let match;
  while ((match = textRegex.exec(xmlText)) !== null) {
    const attrs = match[1];
    const content = match[2];
    
    // Strip nested tags, CDATA, decode entities
    const text = decodeHtmlEntities(content.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '')).trim();
    
    const startMatch = attrs.match(/start="([\d.]+)"/);
    const durMatch = attrs.match(/dur="([\d.]+)"/);
    
    if (text.length > 0) {
      result.push({
        text,
        offset: startMatch ? parseFloat(startMatch[1]) * 1000 : result.length * 3000,
        duration: durMatch ? parseFloat(durMatch[1]) * 1000 : 3000,
        timingSource: startMatch ? 'provider' : 'inferred',
      });
    }
  }
  
  if (result.length > 0) return result;

  // Try <p> tags next (timed text/srv3 formats)
  const pRegex = /<p\s+([^>]*?)>([\s\S]*?)<\/p>/gi;
  while ((match = pRegex.exec(xmlText)) !== null) {
    const attrs = match[1];
    const content = match[2];
    
    const text = decodeHtmlEntities(content.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '')).trim();
    
    const tMatch = attrs.match(/t="([\d.]+)"/);
    const dMatch = attrs.match(/d="([\d.]+)"/);
    
    if (text.length > 0) {
      result.push({
        text,
        offset: tMatch ? parseFloat(tMatch[1]) : result.length * 3000,
        duration: dMatch ? parseFloat(dMatch[1]) : 3000,
        timingSource: tMatch ? 'provider' : 'inferred',
      });
    }
  }

  if (result.length > 0) return result;
  
  // Last resort: simple regex match of anything inside tags if the formats above didn't match
  const fallbackTextRegex = /<text[^>]*>([\s\S]*?)<\/text>/gi;
  let fallbackMatch;
  while ((fallbackMatch = fallbackTextRegex.exec(xmlText)) !== null) {
    const text = decodeHtmlEntities(fallbackMatch[1].replace(/<[^>]+>/g, '')).trim();
    if (text.length > 0) {
      result.push({
        text,
        offset: result.length * 3000,
        duration: 3000,
        timingSource: 'inferred',
      });
    }
  }

  return result;
}

// Read the caption formats offered by the player within the same deadline.
async function recoverCaptionTracks(tracks, preferredLanguage, headers, budget) {
  return recoverYouTubeCaptions(tracks, {
    preferredLanguage,
    claimVtt: budget.claimVtt,
    fetchText: async captionUrl => {
      const response = await budget.fetch(captionUrl, { headers, redirect: 'error' }, 'text');
      return response.ok ? response.data : null;
    },
    parseJson: parseJson3Captions,
    parseXml: parseXmlCaptions,
  });
}

// ─── JSON3 Caption Parser ───────────────────────────────────────────────
// YouTube's json3 format: { events: [{ tStartMs, dDurationMs, segs: [{utf8}] }] }
function parseJson3Captions(jsonText) {
  const result = [];
  let data;
  try {
    data = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
  } catch {
    return result;
  }
  const events = data?.events || [];
  for (const event of events) {
    if (!event.segs || event.segs.length === 0) continue;
    const text = decodeHtmlEntities(
      event.segs.map(s => s.utf8 || '').join('').replace(/\n/g, ' ')
    ).trim();
    if (text.length > 0) {
      result.push({
        text,
        offset: event.tStartMs || 0,
        duration: event.dDurationMs || 3000,
        timingSource: 'provider',
      });
    }
  }
  return result;
}

// ─── Route ───────────────────────────────────────────────────────────────────

async function fetchTranscriptLibrary(videoId, budget) {
  try {
    const items = await withYouTubeTimeout(async signal => {
      const { YoutubeTranscript } = await import('@danielxceron/youtube-transcript');
      // This library has no abort option. Do not start it after expiry.
      if (signal.aborted || !budget.remaining()) return null;
      return YoutubeTranscript.fetchTranscript(videoId);
    }, budget.remaining());
    if (items && items.length > 0) {
      return items.map(item => ({
        text: item.text,
        offset: item.offset || 0,
        duration: item.duration || 3000,
        timingSource: Number.isFinite(Number(item.offset)) ? 'provider' : 'inferred',
      }));
    }
  } catch (e) {
    logger.warn(`[YouTube] Library fallback failed: ${e.message}`);
  }
  return null;
}

async function extractWithRetry(videoId, budget, maxAttempts = 3, preferredLanguage = 'en') {
  const configuredKey = serverProvidersAllowed() ? process.env.YOUTUBE_INNERTUBE_API_KEY : null;
  const serverKey = isPlaceholderKey(configuredKey) ? null : configuredKey;
  let lastError = null;
  let fallbackMetadata = null;
  const rememberMetadata = (details, tracks) => {
    if (!details?.title) return;
    const candidate = {
      title: details.title,
      description: details.shortDescription || '',
      author: details.author || 'Unknown Channel',
      keywords: details.keywords || [],
      extractedBy: 'innertube_metadata',
      availableTranscriptLanguages: [...new Set(tracks.map(track => track.languageCode).filter(Boolean))],
    };
    if (!fallbackMetadata || candidate.description.length > fallbackMetadata.description.length) {
      fallbackMetadata = candidate;
    }
  };
  const diagnostics = [];
  // A playback restriction is final. Keep any public metadata and offer local recovery.
  const restricted = status => ['LOGIN_REQUIRED', 'AGE_CHECK_REQUIRED', 'CONTENT_CHECK_REQUIRED', 'UNPLAYABLE'].includes(status);
  const stop = () => ({ transcript: null, metadata: fallbackMetadata, identity: null, diagnostics, captionBlocked: true });
  const mobileUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
  const desktopUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
  const url = `https://www.youtube.com/watch?v=${videoId}`;

  // First check the public web player.
  try {
    logger.info(`[YouTube] Direct InnerTube WEB player API fetch for video ${videoId}`);
    const webPlayerUrl = serverKey
      ? `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(serverKey)}&prettyPrint=false`
      : 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
    const webClientVersion = '2.20240415.01.00';
    
    const playerResponse = await budget.fetch(webPlayerUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': desktopUA,
        'X-Youtube-Client-Name': '1',
        'X-Youtube-Client-Version': webClientVersion,
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        'Origin': 'https://www.youtube.com',
        'Referer': url,
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: webClientVersion,
            hl: 'en',
            gl: 'US'
          }
        },
        videoId,
        playbackContext: { contentPlaybackContext: { signatureTimestamp: Math.floor(Date.now() / 1000) - 1000 } }
      })
    });

    if (playerResponse.ok) {
      const playerData = playerResponse.data;
      const playabilityStatus = playerData?.playabilityStatus || {};
      const videoDetails = playerData?.videoDetails || {};
      const captionTracks = offeredCaptionTracks(playerData, videoId);
      rememberMetadata(videoDetails, captionTracks);
      diagnostics.push({
        client: 'WEB',
        status: playabilityStatus.status || null,
        reason: playabilityStatus.reason || null,
        hasMetadata: Boolean(videoDetails.title),
        captionTrackCount: captionTracks.length,
        availableLanguages: [...new Set(captionTracks.map(track => track.languageCode).filter(Boolean))],
      });

      if (restricted(playabilityStatus.status)) return stop();
      if (!videoDetails?.title && !captionTracks.length) {
        throw new Error(`WEB player unavailable: ${playabilityStatus.reason || playabilityStatus.status || 'missing video details'}`);
      }

      if (playabilityStatus.status === 'OK') {
        let transcript = [];
        let selectedTrack = null;

        if (captionTracks.length > 0) {
          const recovered = await recoverCaptionTracks(captionTracks, preferredLanguage, {
            'User-Agent': desktopUA, 'Referer': url,
          }, budget);
          transcript = recovered.transcript;
          selectedTrack = recovered.track;
        }

        if (transcript.length > 0) {
          const metadata = {
            title: videoDetails?.title || `YouTube Video: ${videoId}`,
            description: videoDetails?.shortDescription || '',
            author: videoDetails?.author || 'Unknown Channel',
            keywords: videoDetails?.keywords || [],
            extractedBy: 'innertube_web_direct',
            attempt: 1,
            transcriptLanguage: selectedTrack?.languageCode || null,
            selectedTrackKind: selectedTrack?.kind || 'manual',
            availableTranscriptLanguages: [...new Set(captionTracks.map(track => track.languageCode).filter(Boolean))],
          };

          return { transcript, metadata, identity: { name: 'WEB_DIRECT', ua: desktopUA, clientName: 'WEB' }, diagnostics };
        } else {
          logger.warn(`[YouTube] WEB direct returned no transcript lines. Falling through.`);
        }
      } else {
        logger.warn(`[YouTube] WEB playability status is ${playabilityStatus.status || 'unknown'}: ${playabilityStatus.reason || 'no reason'}`);
      }
    } else {
      logger.warn(`[YouTube] WEB player response returned HTTP ${playerResponse.status}`);
    }
  } catch (directError) {
    logger.warn(`[YouTube] Direct InnerTube WEB attempt failed: ${directError.message}`);
  }

  // Strategy 1.5: Direct InnerTube ANDROID client. This path is the most
  // reliable from datacenter IPs, but caption URLs can occasionally return an
  // empty body. Retry the complete player + caption exchange before falling
  // back to the rate-limit-prone watch-page scraper.
  for (let androidAttempt = 1; androidAttempt <= 3 && budget.remaining(); androidAttempt += 1) {
    try {
      logger.info(`[YouTube] Direct InnerTube ANDROID attempt ${androidAttempt}/3 for video ${videoId}`);
      const androidUA = 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)';
      const androidBody = JSON.stringify({
        context: {
          client: {
            clientName: 'ANDROID',
            clientVersion: '20.10.38',
            hl: 'en',
            gl: 'US'
          }
        },
        videoId
      });

      const playerResponse = await budget.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': androidUA,
        },
        body: androidBody
      });

      if (!playerResponse.ok) {
        throw new Error(`ANDROID player API returned HTTP ${playerResponse.status}`);
      }

      const playerData = playerResponse.data;
      const playabilityStatus = playerData?.playabilityStatus || {};
      const videoDetails = playerData?.videoDetails || {};
      const captionTracks = offeredCaptionTracks(playerData, videoId);
      rememberMetadata(videoDetails, captionTracks);
      diagnostics.push({
        client: 'ANDROID',
        attempt: androidAttempt,
        status: playabilityStatus.status || null,
        reason: playabilityStatus.reason || null,
        hasMetadata: Boolean(videoDetails.title),
        captionTrackCount: captionTracks.length,
        availableLanguages: [...new Set(captionTracks.map(track => track.languageCode).filter(Boolean))],
      });
      if (restricted(playabilityStatus.status)) return stop();
      if ((!videoDetails?.title && !captionTracks.length) || playabilityStatus.status !== 'OK') {
        const unavailableError = new Error(`ANDROID player unavailable: ${playabilityStatus.reason || playabilityStatus.status || 'missing video details'}`);
        unavailableError.definitive = !videoDetails?.title && /unavailable|private|removed/i.test(playabilityStatus.reason || '');
        throw unavailableError;
      }

      if (captionTracks.length === 0) {
        throw new Error('ANDROID player returned no caption tracks');
      }

      const { transcript, track } = await recoverCaptionTracks(captionTracks, preferredLanguage, {
        'User-Agent': androidUA, 'Accept-Language': 'en-US,en;q=0.9',
      }, budget);

      if (transcript.length === 0) {
        throw new Error('ANDROID caption tracks returned no transcript lines');
      }

      const metadata = {
        title: videoDetails.title,
        description: videoDetails.shortDescription || '',
        author: videoDetails.author || 'Unknown Channel',
        keywords: videoDetails.keywords || [],
        extractedBy: 'innertube_android_direct',
        attempt: androidAttempt,
        transcriptLanguage: track?.languageCode || null,
        selectedTrackKind: track?.kind || 'manual',
        availableTranscriptLanguages: [...new Set(captionTracks.map(candidate => candidate.languageCode).filter(Boolean))],
      };

      return {
        transcript,
        metadata,
        identity: { name: 'ANDROID_DIRECT', ua: androidUA, clientName: 'ANDROID' },
        diagnostics
      };
    } catch (androidError) {
      logger.warn(`[YouTube] Direct InnerTube ANDROID attempt ${androidAttempt} failed: ${androidError.message}`);
      lastError = androidError;
      if (androidError.definitive) break;
      if (androidAttempt < 3) {
        await budget.pause(750 * androidAttempt);
      }
    }
  }

  // Strategy 2: HTML scraping for session cookies + InnerTube (handles bot detection via cookies)
  for (let attempt = 1; attempt <= maxAttempts && budget.remaining(); attempt++) {
    let apiKey = null;
    try {
      logger.info(`[YouTube] extractWithRetry scraping attempt ${attempt}/${maxAttempts} for video ${videoId}`);

      // 1. Fetch watch page with desktop User-Agent (better datacenter acceptance than mobile)
      const pageResponse = await budget.fetch(url, {
        headers: {
          'User-Agent': desktopUA,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept-Encoding': 'gzip, deflate, br',
          'Connection': 'keep-alive',
          'Upgrade-Insecure-Requests': '1',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'none',
          'Cache-Control': 'max-age=0',
        }
      }, 'text');

      if (!pageResponse.ok) {
        throw new Error(`Failed to fetch watch page: HTTP ${pageResponse.status}`);
      }

      const html = pageResponse.data;

      // Extract cookies
      let setCookies = [];
      if (typeof pageResponse.headers.getSetCookie === 'function') {
        setCookies = pageResponse.headers.getSetCookie();
      } else if (typeof pageResponse.headers.raw === 'function') {
        const rawHeaders = pageResponse.headers.raw();
        setCookies = rawHeaders['set-cookie'] || [];
      } else {
        const rawCookie = pageResponse.headers.get('set-cookie');
        setCookies = rawCookie ? rawCookie.split(',') : [];
      }
      const sessionCookie = setCookies.map(c => c.split(';')[0]).join('; ');

      // Extract INNERTUBE_API_KEY
      const apiKeyMatch = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/) || html.match(/"innertubeApiKey"\s*:\s*"([^"]+)"/);
      apiKey = apiKeyMatch ? apiKeyMatch[1] : serverKey;
      if (isPlaceholderKey(apiKey)) {
        throw new Error('YouTube did not expose a usable InnerTube client credential for this request.');
      }

      // Extract clientVersion
      const clientVersionMatch = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/) || html.match(/"clientVersion"\s*:\s*"([^"]+)"/);
      const clientVersion = clientVersionMatch ? clientVersionMatch[1] : '2.20240415.01.00';

      // Extract visitorData
      const visitorDataMatch = html.match(/"visitorData"\s*:\s*"([^"]+)"/) || html.match(/"visitor_data"\s*:\s*"([^"]+)"/);
      const visitorData = visitorDataMatch ? visitorDataMatch[1] : undefined;

      logger.info('[YouTube] Player parameters available for caption lookup.');

      // 2. Call player API with MWEB client context
      const playerResponse = await budget.fetch(`https://www.youtube.com/youtubei/v1/player?key=${apiKey}&prettyPrint=false`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': mobileUA,
          'Referer': url,
          'Cookie': sessionCookie
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'MWEB',
              clientVersion: clientVersion,
              originalUrl: url,
              visitorData: visitorData,
              hl: 'en',
              gl: 'US'
            }
          },
          videoId,
          playbackContext: { contentPlaybackContext: { signatureTimestamp: Math.floor(Date.now() / 1000) - 1000 } }
        })
      });

      if (!playerResponse.ok) {
        throw new Error(`InnerTube player API returned HTTP ${playerResponse.status}`);
      }

      const playerData = playerResponse.data;
      const playabilityStatus = playerData?.playabilityStatus || {};
      const videoDetails = playerData?.videoDetails || {};
      const captionTracks = offeredCaptionTracks(playerData, videoId);
      rememberMetadata(videoDetails, captionTracks);
      diagnostics.push({
        client: 'MWEB',
        attempt,
        status: playabilityStatus.status || null,
        reason: playabilityStatus.reason || null,
        hasMetadata: Boolean(videoDetails.title),
        captionTrackCount: captionTracks.length,
        availableLanguages: [...new Set(captionTracks.map(track => track.languageCode).filter(Boolean))],
      });

      if (restricted(playabilityStatus.status)) return stop();
      if ((!videoDetails?.title && !captionTracks.length) || playabilityStatus.status !== 'OK') {
        throw new Error(`MWEB player unavailable: ${playabilityStatus.reason || playabilityStatus.status || 'missing video details'}`);
      }

      let transcript = [];
      let selectedTrack = null;

      if (captionTracks.length > 0) {
        const recovered = await recoverCaptionTracks(captionTracks, preferredLanguage, {
          'User-Agent': mobileUA, 'Referer': url, 'Cookie': sessionCookie,
        }, budget);
        transcript = recovered.transcript;
        selectedTrack = recovered.track;
      } else {
        logger.warn('[YouTube] No caption tracks returned in InnerTube player response.');
      }

      const metadata = {
        title: videoDetails?.title || `YouTube Video: ${videoId}`,
        description: videoDetails?.shortDescription || fallbackMetadata?.description || '',
        author: videoDetails?.author || fallbackMetadata?.author || 'Unknown Channel',
        keywords: videoDetails?.keywords || fallbackMetadata?.keywords || [],
        extractedBy: 'innertube_mweb',
        attempt,
        transcriptLanguage: selectedTrack?.languageCode || null,
        selectedTrackKind: selectedTrack?.kind || 'manual',
        availableTranscriptLanguages: [...new Set(captionTracks.map(track => track.languageCode).filter(Boolean))],
      };

      const identity = {
        name: 'MWEB_SOVEREIGN',
        ua: mobileUA,
        clientName: 'MWEB'
      };

      return { transcript, metadata, identity, diagnostics };
    } catch (err) {
      logger.error(`[YouTube] extractWithRetry attempt ${attempt} failed: ${err.message}`);
      lastError = err;
      if (attempt < maxAttempts) {
        await budget.pause(1000);
      }
    }
  }

  return { transcript: null, metadata: fallbackMetadata, identity: null, error: lastError, diagnostics };
}

async function assertYouTubeQuota(userId) {
  if (!userId) return;
  const db = await getDatabase();
  const user = await dbHelpers.getUserById(userId);
  if (!user) return;
  const now = new Date();
  const lastReset = user.lastExtractionReset ? new Date(user.lastExtractionReset) : new Date(0);
  const isNewDay = now.toDateString() !== lastReset.toDateString();
  const currentUsage = isNewDay ? 0 : (user.youtubeExtractionsToday || 0);
  const limit = user.accountType === 'agent' ? 50 : 10;
  if (currentUsage >= limit) {
    throw new AppError(429, 'USAGE_LIMIT_REACHED', `Daily extraction limit of ${limit} reached.`);
  }
  if (isNewDay) {
    await db.update(users)
      .set({ youtubeExtractionsToday: 0, lastExtractionReset: now })
      .where(eq(users.id, userId));
  }
}

async function recordYouTubeExtraction(userId) {
  if (!userId) return;
  const db = await getDatabase();
  await db.update(users)
    .set({ youtubeExtractionsToday: sql`${users.youtubeExtractionsToday} + 1` })
    .where(eq(users.id, userId));
}

function mergeVideoMetadata(videoId, extractedMetadata, oembedMetadata) {
  const extracted = extractedMetadata || {};
  const extractedTitle = String(extracted.title || '');
  const hasRealExtractedTitle = extractedTitle && !extractedTitle.startsWith('YouTube Video:');
  return {
    ...(oembedMetadata || {}),
    ...extracted,
    title: hasRealExtractedTitle
      ? extractedTitle
      : (oembedMetadata?.title || `YouTube Video: ${videoId}`),
    author: extracted.author && extracted.author !== 'Unknown Channel'
      ? extracted.author
      : (oembedMetadata?.author || 'Unknown Channel'),
    thumbnail: extracted.thumbnail || oembedMetadata?.thumbnail || null,
    canonicalUrl: extracted.canonicalUrl || oembedMetadata?.canonicalUrl || `https://www.youtube.com/watch?v=${videoId}`,
  };
}

async function performYouTubeExtraction({ url, preferredLanguage = 'en' }) {
  const videoId = extractYouTubeVideoId(url);
  if (!videoId) throw new AppError(400, 'INVALID_URL', 'Invalid YouTube URL');

  const normalizedVideoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const preferSupadata = process.env.SUPADATA_PREFER === '1';
  let transcript = null;
  let metadata = null;
  let identity = null;
  let error = null;
  let supadataResult = null;
  let diagnostics = [];

  if (preferSupadata && isSupadataConfigured()) {
    try {
      supadataResult = await fetchSupadataTranscript(normalizedVideoUrl, { lang: preferredLanguage });
      if (supadataResult?.transcript?.length) {
        transcript = supadataResult.transcript;
        metadata = { ...(supadataResult.metadata || {}), extractedBy: `supadata_${supadataResult.mode}` };
        identity = { name: 'SUPADATA', clientName: 'SUPADATA' };
        diagnostics.push({ client: 'SUPADATA', status: 'OK', reason: null, hasMetadata: Boolean(metadata.title), captionTrackCount: transcript.length });
      }
    } catch (supadataError) {
      diagnostics.push({ client: 'SUPADATA', status: 'ERROR', reason: 'Caption provider unavailable', hasMetadata: false, captionTrackCount: 0 });
      logger.warn(`[Supadata] Preferred extraction failed; continuing with StudyPod extractors: ${supadataError.status || 'unavailable'}`);
    }
  }

  let captionBlocked = false;
  const budget = createCaptionBudget(videoId);
  const metadataRequest = fetchOEmbedMetadata(videoId, budget);
  if (!transcript?.length) {
    const nativeResult = await extractWithRetry(videoId, budget, 3, preferredLanguage);
    transcript = nativeResult.transcript;
    metadata = nativeResult.metadata;
    identity = nativeResult.identity;
    error = nativeResult.error;
    captionBlocked = nativeResult.captionBlocked === true || budget.blocked;
    diagnostics = [...diagnostics, ...(nativeResult.diagnostics || [])];
  }

  if (!captionBlocked && !transcript?.length && budget.remaining()) {
    logger.info('[YouTube] Native extractors unavailable; trying transcript library fallback.');
    const libItems = await fetchTranscriptLibrary(videoId, budget);
    if (libItems?.length) {
      transcript = libItems;
      metadata = metadata || {};
      metadata.extractedBy = 'library';
      identity = { name: 'TRANSCRIPT_LIBRARY', clientName: 'LIBRARY' };
      error = null;
      diagnostics.push({ client: 'LIBRARY', status: 'OK', reason: null, hasMetadata: Boolean(metadata.title), captionTrackCount: libItems.length });
    }
  }

  let ytdlpResult = null;
  if (!captionBlocked && !transcript?.length && isYtDlpFallbackEnabled()) {
    logger.info('[YouTube] Native extractors unavailable; trying optional yt-dlp transcript fallback.');
    ytdlpResult = await fetchYtDlpTranscript(normalizedVideoUrl, { language: preferredLanguage });
    if (ytdlpResult?.transcript?.length) {
      transcript = ytdlpResult.transcript;
      metadata = {
        ...(metadata || {}),
        extractedBy: 'yt_dlp',
        transcriptLanguage: ytdlpResult.language || preferredLanguage,
        selectedTrackKind: ytdlpResult.mode || 'caption',
        availableTranscriptLanguages: [
          ...(metadata?.availableTranscriptLanguages || []),
          ...(ytdlpResult.availableLanguages || []),
        ],
      };
      identity = { name: 'YT_DLP', clientName: 'YT_DLP' };
      error = null;
      diagnostics.push({
        client: 'YT_DLP',
        status: 'OK',
        reason: null,
        hasMetadata: Boolean(metadata.title),
        captionTrackCount: transcript.length,
        availableLanguages: ytdlpResult.availableLanguages || [],
      });
    } else {
      diagnostics.push({
        client: 'YT_DLP',
        status: 'UNAVAILABLE',
        reason: 'yt-dlp was unavailable or returned no usable subtitle file.',
        hasMetadata: Boolean(metadata?.title),
        captionTrackCount: 0,
        availableLanguages: [],
      });
    }
  }

  if (!captionBlocked && !transcript?.length && !preferSupadata && isSupadataConfigured()) {
    try {
      logger.info('[YouTube] Native extractors unavailable; trying Supadata timestamped fallback.');
      supadataResult = await fetchSupadataTranscript(normalizedVideoUrl, { lang: preferredLanguage });
      if (supadataResult?.transcript?.length) {
        transcript = supadataResult.transcript;
        metadata = {
          ...(metadata || {}),
          ...(supadataResult.metadata || {}),
          extractedBy: `supadata_${supadataResult.mode}`,
        };
        identity = { name: 'SUPADATA', clientName: 'SUPADATA' };
        error = null;
        diagnostics.push({ client: 'SUPADATA', status: 'OK', reason: null, hasMetadata: Boolean(metadata.title), captionTrackCount: transcript.length });
      }
    } catch (supadataError) {
      diagnostics.push({ client: 'SUPADATA', status: 'ERROR', reason: 'Caption provider unavailable', hasMetadata: false, captionTrackCount: 0 });
      logger.warn(`[Supadata] Fallback failed: ${supadataError.status || 'unavailable'}`);
    }
  }

  const oembedMetadata = await metadataRequest;
  metadata = mergeVideoMetadata(videoId, metadata, oembedMetadata);
  const availableTranscriptLanguages = [...new Set([
    ...(metadata.availableTranscriptLanguages || []),
    ...(supadataResult?.availableLanguages || []),
    ...diagnostics.flatMap(item => item.availableLanguages || []),
  ].filter(Boolean))];
  const transcriptLanguage = supadataResult?.language
    || metadata.transcriptLanguage
    || preferredLanguage
    || null;
  transcript = normalizeTranscriptSegments(
    (transcript || []).map(item => ({ ...item, lang: item.lang || transcriptLanguage })),
  );
  const transcriptQuality = assessTranscriptQuality(transcript);
  const hasRealMetadata = Boolean(metadata.title && !metadata.title.startsWith('YouTube Video:'));
  const availability = classifyYouTubeAvailability(diagnostics, {
    hasMetadata: hasRealMetadata,
    hasTranscript: transcript.length > 0,
  });

  if (transcript.length === 0 && !hasRealMetadata && ['private', 'restricted', 'region_blocked', 'unavailable'].includes(availability.status)) {
    throw new AppError(404, availability.code, availability.reason);
  }
  if (transcript.length === 0 && !hasRealMetadata) {
    throw new AppError(422, availability.code, availability.reason);
  }

  const transcriptProvider = supadataResult?.transcript?.length
    ? 'supadata'
    : (ytdlpResult?.transcript?.length ? 'yt-dlp' : (metadata.extractedBy || 'studypod-native'));
  const participants = extractParticipantCandidates(metadata.title);
  const chapters = parseYouTubeChapters(metadata.description || '');
  const extractionWarning = transcript.length === 0
    ? 'Video metadata is available, but no transcript could be extracted. Do not answer transcript-specific questions from this source.'
    : (transcriptQuality.warnings.length ? transcriptQuality.warnings.join(' ') : undefined);
  const finalMetadata = {
    ...metadata,
    videoId,
    participants,
    chapters,
    videoAvailability: availability.status,
    availabilityReason: availability.reason,
    transcriptStatus: transcriptQuality.status,
    transcriptLineCount: transcript.length,
    transcriptProvider,
    transcriptMode: supadataResult?.mode || 'native',
    transcriptLanguage,
    selectedTrackKind: metadata.selectedTrackKind || null,
    availableTranscriptLanguages,
    transcriptQuality,
    timingQuality: transcriptQuality.timingQuality,
    timestampedTranscript: transcriptQuality.seekable,
    transcriptSegments: transcript.slice(0, 5000).map(item => ({
      text: item.text,
      offset: item.offset,
      duration: item.duration,
      lang: item.lang || null,
      timingSource: item.timingSource,
    })),
    supadataBillableRequests: supadataResult?.billableRequests || 0,
    channelId: metadata.channelId || null,
    thumbnail: metadata.thumbnail || null,
    publishedAt: metadata.publishedAt || null,
    canonicalUrl: metadata.canonicalUrl || normalizedVideoUrl,
    providerCapabilities: {
      seekableCitations: transcriptQuality.seekable,
      timestampedSegments: transcriptQuality.timingQuality !== 'none',
      metadata: hasRealMetadata,
      qualityAssessment: true,
      languageSelection: true,
    },
    extractionWarning,
    captionRetryable: !captionBlocked && budget.remaining() > 0,
    extractionDiagnostics: diagnostics,
    sovereign_signal: {
      identity: identity?.name || 'metadata',
      farm_health: transcript.length > 0 ? 'nominal' : 'metadata_only',
      timestamp: new Date().toISOString(),
    },
  };
  const structuredContent = buildYouTubeStructuredContent({
    transcript,
    metadata: finalMetadata,
    quality: transcriptQuality,
    chapters,
  });

  return {
    statusCode: transcript.length > 0 ? 200 : 206,
    extractionSuccess: transcript.length > 0,
    payload: {
      transcript,
      metadata: finalMetadata,
      structuredContent,
      extractionWarning,
    },
    error,
  };
}

router.get('/youtube-transcript', authenticateToken, requireScope('sources:read'), async (req, res, next) => {
  try {
    const { url, language = 'en' } = req.query;
    if (!url) throw new AppError(400, 'MISSING_URL', 'Missing url parameter');
    const userId = req.user?.userId || req.user?.id;
    await assertYouTubeQuota(userId);
    const result = await performYouTubeExtraction({ url, preferredLanguage: String(language || 'en') });
    if (result.extractionSuccess) await recordYouTubeExtraction(userId);
    res.status(result.statusCode).json(result.payload);
  } catch (error) {
    logger.error('[YouTube] Error:', error);
    if (error instanceof AppError || error.statusCode) return next(error);
    return next(new AppError(500, 'YOUTUBE_EXTRACTION_FAILED', error.message));
  }
});

router.post('/ingest', authenticateToken, requireScope('sources:write', { bodyField: 'notebookId' }), async (req, res, next) => {
  try {
    const { notebookId, url, language = 'en', title } = req.body || {};
    if (!notebookId) throw new AppError(400, 'MISSING_NOTEBOOK_ID', 'notebookId is required');
    if (!url) throw new AppError(400, 'MISSING_URL', 'url is required');
    const userId = req.user?.userId || req.user?.id;
    const notebook = await dbHelpers.getNotebookById(notebookId, userId);
    if (!notebook) throw new AppError(404, 'NOTEBOOK_NOT_FOUND', 'Notebook not found');
    await assertYouTubeQuota(userId);
    const result = await performYouTubeExtraction({ url, preferredLanguage: String(language || 'en') });
    const sourceId = uuidv4();
    const sourceTitle = String(title || result.payload.metadata.title).trim();
    await dbHelpers.createSource(
      sourceId,
      notebookId,
      userId,
      sourceTitle,
      'youtube',
      result.payload.structuredContent,
      result.payload.metadata.canonicalUrl,
      JSON.stringify(result.payload.metadata),
      null,
      result.payload.structuredContent.length,
    );
    await dbHelpers.updateSource(sourceId, userId, {
      processing_status: result.extractionSuccess ? 'completed' : 'degraded',
    });
    if (result.extractionSuccess) await recordYouTubeExtraction(userId);
    const sources = await dbHelpers.getSourcesByNotebookId(notebookId, userId);
    const source = sources.find(item => item.id === sourceId);
    res.status(201).json({
      source,
      extraction: {
        videoId: result.payload.metadata.videoId,
        transcriptStatus: result.payload.metadata.transcriptStatus,
        transcriptQuality: result.payload.metadata.transcriptQuality,
        transcriptProvider: result.payload.metadata.transcriptProvider,
        videoAvailability: result.payload.metadata.videoAvailability,
      },
    });
  } catch (error) {
    logger.error('[YouTube] Ingest error:', error);
    if (error instanceof AppError || error.statusCode) return next(error);
    return next(new AppError(500, 'YOUTUBE_INGEST_FAILED', error.message));
  }
});

router.get('/providers', authenticateToken, (req, res) => {
  res.json({
    providers: {
      native: { enabled: true, priority: process.env.SUPADATA_PREFER === '1' ? 2 : 1 },
      ytdlp: {
        enabled: isYtDlpFallbackEnabled(),
        priority: process.env.SUPADATA_PREFER === '1' ? 3 : 2,
        openSource: true,
        localRuntimeDependency: true,
        timestampedSegments: true,
      },
      supadata: {
        configured: isSupadataConfigured(),
        priority: process.env.SUPADATA_PREFER === '1' ? 1 : 3,
        mode: supadataConfig.defaultMode,
        metadataEnabled: supadataConfig.metadataEnabled,
        timestampedSegments: true,
        serverSideOnly: true,
      },
    },
  });
});

export default router;
