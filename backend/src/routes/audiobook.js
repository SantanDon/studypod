import express from "express";
import { serverProvidersAllowed } from "../services/serverProviderPolicy.js";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";
import { randomUUID } from "crypto";
import { execFile } from "child_process";
import { promisify } from "util";
import { Worker } from "worker_threads";
import multer from "multer";
import { logger } from "../utils/logger.js";
import { authenticateToken, requireScope } from "../middleware/auth.js";
import { singleFileUploadLimits } from "../middleware/uploadSecurity.js";
import {
  getAudiobookRuntimeCapabilities,
  requireAudiobookRuntime,
} from "../services/audiobookRuntimeService.js";
import {
  LITERARY_PRESETS,
  analyzeLiteraryDirection,
  buildNarrationSegments,
  createNarrationSignature,
  extractPronunciationCandidates,
  resolvePronunciationEntries,
  resolveLiteraryPreset,
} from "../services/audiobookDirectionService.js";
import {
  SUPPORTED_BOOK_EXTENSIONS,
  buildBookResponse,
  extractBookFromFile,
  getChapterTextFromManifest,
  getChaptersWithTitles,
  isSupportedBookFile,
  loadBookManifest,
  parseEpub,
  sanitizeFileName,
  saveBookManifestAsync,
} from "../services/audiobookBookService.js";
import { narrationPreview, previewCacheKey, runPreview } from "../services/narrationPreview.js";
import { prepareNarrationText } from "../services/audiobookNarrationTextService.js";
import { generateKokoroAudio, prepareKokoroSegments } from "../services/kokoroGenerationService.js";
import {
  audiobookRenderAdmission,
  awaitAudiobookSpeechWithCancellation,
} from "../services/audiobookRenderAdmission.js";
import {
  canonicalAudiobookWavArgs,
  chapterCacheKeyFor,
  createBookContentSignature,
  audiobookChapterMetadata,
  wavDurationSeconds,
  finalAudiobookEncodingArgs,
  hasCompleteChapterDuration,
  isCanonicalAudiobookWav,
  isUsableAudioFile,
  probeAudioDurationSeconds,
} from "../services/audiobookMediaService.js";
import { resolveCompactChapterPlaybackAsset } from "../services/audiobookChapterPlaybackService.js";
import {
  addAudiobookBookmark,
  buildPublicPlaybackManifest,
  cancelAudiobookRender,
  createAudiobookRenderId,
  initializeAudiobookRender,
  mutateAudiobookManifest,
  patchAudiobookRender,
  patchAudiobookRenderChapter,
  removeAudiobookBookmark,
  updateAudiobookListenerState,
} from "../services/audiobookManifestService.js";

import { selectNarrationChapterIds } from "../services/audiobookSelectionService.js";
import { createDeleteAudiobookAudioHandler } from "../services/audiobookAudioDeletionService.js";
import { createDeleteAudiobookBookHandler } from "../services/audiobookBookDeletionService.js";
import { createAudiobookAdmissionGuard, isOwnedAudiobookManifest } from "../services/audiobookRequestGuard.js";
import { createAudiobookNarrationReadHandler } from "../services/audiobookNarrationReadService.js";
import { extractUploadedBook } from "../services/audiobookUploadService.js";

const router = express.Router();
router.use(authenticateToken, requireScope("sources:read"));
const requireAudiobookWrite = requireScope("sources:write");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ephemeralHost = Boolean(process.env.VERCEL) || process.env.RENDER === "true";
const audiobookRuntimeCapabilities = getAudiobookRuntimeCapabilities({
  isVercel: ephemeralHost,
});
const requireRuntime = requireAudiobookRuntime(audiobookRuntimeCapabilities);
const configuredStorageRoot = String(
  process.env.AUDIOBOOK_STORAGE_DIR || "",
).trim();
const UPLOADS_DIR = configuredStorageRoot
  ? path.resolve(configuredStorageRoot)
  : ephemeralHost
    ? "/tmp/uploads"
    : path.join(__dirname, "../../../uploads");
const AUDIO_CACHE_DIR = path.join(UPLOADS_DIR, "audio_cache");
const MANIFEST_DIR = path.join(UPLOADS_DIR, "audiobook_manifests");
const JOB_DIR = path.join(UPLOADS_DIR, "audiobook_jobs");
const TEMP_DIR = path.join(UPLOADS_DIR, "temp");
const execFileAsync = promisify(execFile);

/**
 * Deliberate AbortSignal wiring for long ffmpeg runs. While the child runs, a
 * short-interval poll rechecks the authoritative cancel tombstone (the only
 * cross-thread signal available to the worker); on cancellation the child is
 * aborted and its partial output removed, and the coded cancellation error is
 * raised so the job resolves as cancelled, never completed. Without a jobId
 * this behaves exactly like the plain promisified execFile. Provider
 * synthesis (Kokoro/Chatterbox) offers no abort hook and stays on bounded
 * chunk checkpoints — cancellation there is cooperative, not instant.
 */
const execFileCancellable = (
  file,
  args,
  { jobId = null, cleanupPath = null, pollMs = 250 } = {},
) => {
  if (!jobId) {
    return execFileAsync(file, args, {
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
  }
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const timer = setInterval(() => {
      if (readAudiobookCancelMarker(jobId).present) {
        clearInterval(timer);
        try {
          controller.abort();
        } catch {}
      }
    }, pollMs);
    if (timer.unref) timer.unref();
    execFile(
      file,
      args,
      {
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        signal: controller.signal,
      },
      (error, stdout, stderr) => {
        clearInterval(timer);
        if (error && readAudiobookCancelMarker(jobId).present) {
          if (cleanupPath) {
            try {
              fs.unlinkSync(cleanupPath);
            } catch {}
          }
          reject(createJobCancelledError());
          return;
        }
        if (error) {
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
};
const MAX_BOOK_UPLOAD_BYTES = Number(
  process.env.AUDIOBOOK_MAX_UPLOAD_BYTES || 80 * 1024 * 1024,
);

for (const dir of [
  UPLOADS_DIR,
  AUDIO_CACHE_DIR,
  MANIFEST_DIR,
  JOB_DIR,
  TEMP_DIR,
]) {
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    logger.warn(`Could not create audiobook directory ${dir}: ${err.message}`);
  }
}

const upload = multer({
  dest: TEMP_DIR,
  limits: singleFileUploadLimits(MAX_BOOK_UPLOAD_BYTES),
  fileFilter: (_req, file, cb) => {
    if (!isSupportedBookFile(file.originalname)) {
      cb(
        new Error(
          `Unsupported book type. Supported: ${SUPPORTED_BOOK_EXTENSIONS.join(", ")}`,
        ),
      );
      return;
    }
    cb(null, true);
  },
});

const VOICE_DETAILS = {
  immersive_narrator: {
    name: "Heart · immersive",
    language: "en-us",
    gender: "Female",
    engineVoice: "af_heart",
    provider: "kokoro",
    recommended: true,
  },
  af_heart: {
    name: "Heart",
    language: "en-us",
    gender: "Female",
    quality: "A",
    provider: "kokoro",
  },
  af_bella: {
    name: "Bella",
    language: "en-us",
    gender: "Female",
    quality: "A-",
    provider: "kokoro",
  },
  af_nicole: {
    name: "Nicole",
    language: "en-us",
    gender: "Female",
    quality: "B-",
    provider: "kokoro",
  },
  bf_emma: {
    name: "Emma",
    language: "en-gb",
    gender: "Female",
    quality: "B-",
    provider: "kokoro",
  },
  bf_isabella: {
    name: "Isabella",
    language: "en-gb",
    gender: "Female",
    quality: "C",
    provider: "kokoro",
  },
  am_michael: {
    name: "Michael",
    language: "en-us",
    gender: "Male",
    quality: "C+",
    provider: "kokoro",
  },
  am_fenrir: {
    name: "Fenrir",
    language: "en-us",
    gender: "Male",
    quality: "C+",
    provider: "kokoro",
  },
  bm_george: {
    name: "George",
    language: "en-gb",
    gender: "Male",
    quality: "C",
    provider: "kokoro",
  },
  chatterbox_default: {
    name: "Expressive narrator",
    language: "en",
    gender: "Adaptive",
    quality: "Experimental",
    provider: "chatterbox",
  },
  chatterbox_reference: {
    name: "Reference voice",
    language: "en",
    gender: "Reference",
    quality: "Experimental",
    provider: "chatterbox",
    requiresReference: true,
  },
  soothing_mix: {
    name: "Legacy rotating mix",
    language: "en",
    gender: "Mixed",
    provider: "kokoro",
    legacy: true,
  },
  mock_narrator: {
    name: "Diagnostic tone",
    language: "none",
    gender: "None",
    provider: "mock",
    diagnostic: true,
  },
};

const AVAILABLE_VOICES = Object.keys(VOICE_DETAILS);

const NARRATION_PROFILES = {
  faithful: {
    label: "Faithful reading",
    speed: 1,
    maxChunkLength: 520,
    chunkPauseMs: 140,
    chapterPauseMs: 1_000,
    exaggeration: 0.48,
    cfgWeight: 0.4,
    defaultVoice: "af_heart",
    chapterVoiceRotation: ["af_heart"],
  },
  immersive: {
    label: "Immersive",
    speed: 0.97,
    maxChunkLength: 430,
    chunkPauseMs: 150,
    chapterPauseMs: 1_100,
    exaggeration: 0.66,
    cfgWeight: 0.34,
    defaultVoice: "af_heart",
    chapterVoiceRotation: ["af_heart"],
  },
  scholarly: {
    label: "Scholarly",
    speed: 0.92,
    maxChunkLength: 500,
    chunkPauseMs: 180,
    chapterPauseMs: 1_200,
    exaggeration: 0.36,
    cfgWeight: 0.46,
    defaultVoice: "af_heart",
    chapterVoiceRotation: ["af_heart"],
  },
  reflective: {
    label: "Reflective",
    speed: 0.9,
    maxChunkLength: 470,
    chunkPauseMs: 220,
    chapterPauseMs: 1_350,
    exaggeration: 0.5,
    cfgWeight: 0.38,
    defaultVoice: "af_heart",
    chapterVoiceRotation: ["af_heart"],
  },
  dramatic: {
    label: "Dramatic",
    speed: 0.98,
    maxChunkLength: 420,
    chunkPauseMs: 130,
    chapterPauseMs: 1_050,
    exaggeration: 0.78,
    cfgWeight: 0.3,
    defaultVoice: "af_heart",
    chapterVoiceRotation: ["af_heart"],
  },
  soothing: {
    label: "Soothing audiobook (legacy)",
    speed: 0.92,
    maxChunkLength: 480,
    chunkPauseMs: 160,
    chapterPauseMs: 1_200,
    defaultVoice: "af_bella",
    chapterVoiceRotation: ["af_bella"],
    legacy: true,
  },
  natural: {
    label: "Natural narrator (legacy)",
    speed: 0.98,
    maxChunkLength: 560,
    chunkPauseMs: 90,
    chapterPauseMs: 900,
    defaultVoice: "af_heart",
    chapterVoiceRotation: ["af_heart"],
    legacy: true,
  },
  crisp: {
    label: "Crisp study voice (legacy)",
    speed: 1.02,
    maxChunkLength: 620,
    chunkPauseMs: 70,
    chapterPauseMs: 750,
    defaultVoice: "af_nicole",
    chapterVoiceRotation: ["af_nicole"],
    legacy: true,
  },
};

const DEFAULT_NARRATION_STYLE = "auto";
const AUDIOBOOK_PIPELINE_VERSION = "v2";
const AUDIOBOOK_EXPORT_VERSION = "e3";
const CHATTERBOX_BASE_URL = String(
  (serverProvidersAllowed() && process.env.AUDIOBOOK_CHATTERBOX_URL) || "",
).replace(/\/+$/, "");
const CHATTERBOX_REFERENCE_AUDIO = String(
  process.env.AUDIOBOOK_CHATTERBOX_REFERENCE_AUDIO || "",
).trim();
const CHATTERBOX_API_TOKEN = String(
  process.env.AUDIOBOOK_CHATTERBOX_API_TOKEN || "",
).trim();
let chatterboxHealthCache = { checkedAt: 0, value: null };

const getChatterboxHeaders = () => ({
  ...(CHATTERBOX_API_TOKEN
    ? { Authorization: `Bearer ${CHATTERBOX_API_TOKEN}` }
    : {}),
});

const getChatterboxHealth = async ({ force = false } = {}) => {
  if (!CHATTERBOX_BASE_URL) return null;
  const now = Date.now();
  if (
    !force &&
    chatterboxHealthCache.value &&
    now - chatterboxHealthCache.checkedAt < 5_000
  ) {
    return chatterboxHealthCache.value;
  }
  try {
    const response = await fetch(`${CHATTERBOX_BASE_URL}/health`, {
      headers: getChatterboxHeaders(),
      signal: AbortSignal.timeout(2_500),
    });
    const value = response.ok
      ? await response.json()
      : { status: "unavailable", httpStatus: response.status };
    chatterboxHealthCache = { checkedAt: now, value };
    return value;
  } catch {
    const value = { status: "unavailable" };
    chatterboxHealthCache = { checkedAt: now, value };
    return value;
  }
};

const getProviderDetails = (chatterboxHealth = null) => ({
  kokoro: {
    name: "Kokoro local",
    available: !ephemeralHost,
    configured: true,
    description: "Fast lightweight local narration",
  },
  chatterbox: {
    name: "Chatterbox expressive",
    available:
      Boolean(CHATTERBOX_BASE_URL) &&
      chatterboxHealth?.status === "ok" &&
      (chatterboxHealth?.model?.status === "ready" ||
        chatterboxHealth?.modelLoaded === true),
    configured: Boolean(CHATTERBOX_BASE_URL),
    warming: chatterboxHealth?.model?.status === "loading",
    modelStatus:
      chatterboxHealth?.model?.status ||
      (chatterboxHealth?.modelLoaded ? "ready" : "idle"),
    health: chatterboxHealth,
    referenceVoiceConfigured: Boolean(
      chatterboxHealth?.referenceVoiceConfigured || CHATTERBOX_REFERENCE_AUDIO,
    ),
    description: CHATTERBOX_BASE_URL
      ? chatterboxHealth?.status === "unavailable"
        ? "The expressive narration bridge is configured but not responding"
        : chatterboxHealth?.model?.status === "loading"
          ? "The expressive model is downloading or loading in the background"
          : chatterboxHealth?.model?.status === "failed"
            ? "The expressive model could not finish loading; warm it up again to retry"
            : chatterboxHealth?.model?.status === "ready" ||
                chatterboxHealth?.modelLoaded
              ? String(chatterboxHealth?.device || "").toLowerCase() === "cpu"
                ? "Expressive narration is ready on CPU, but synthesis can be much slower than playback; use Kokoro for practical full-book renders"
                : "Expressive local narration with optional consented reference voice"
              : "Warm up the expressive engine before previewing or rendering"
      : "Install and connect the optional Chatterbox bridge",
  },
  mock: {
    name: "Diagnostic tone",
    available: true,
    configured: true,
    description: "Non-speech pipeline validation",
  },
});

let KokoroTTS = null;
let tts = null;
const generationJobs = new Map();
const activeWorkerJobs = new Set();

export const AUDIOBOOK_JOB_CANCELLED = "cancelled";
export const AUDIOBOOK_CANCEL_MARKER_VERSION = 1;

export const isCancelledAudiobookJob = (job) =>
  job?.status === AUDIOBOOK_JOB_CANCELLED;

const cancelMarkerPathFor = (jobId) =>
  path.join(JOB_DIR, `${safeCachePart(jobId)}.cancelled.json`);

/**
 * Authoritative persistent cancellation tombstone. Written atomically
 * (tmp+rename, no copy-over fallback); any write failure is returned to the
 * caller and must block the success acknowledgment. Reads fail closed: a
 * missing marker means "not cancelled", any other marker problem means
 * "cancelled".
 */
export const writeAudiobookCancelMarker = (
  jobId, ownerId, { renderId = null, bookFileName = null } = {},
) => {
  const marker = { version: AUDIOBOOK_CANCEL_MARKER_VERSION, jobId, ownerId,
    renderId, bookFileName, cancelledAt: new Date().toISOString() };
  const target = cancelMarkerPathFor(jobId);
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(marker, null, 2), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temporary, target);
    return { ok: true, marker };
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch { /* Preserve the original storage failure. */ }
    return { ok: false, error };
  }
};

export const readAudiobookCancelMarker = (jobId) => {
  try {
    const marker = JSON.parse(fs.readFileSync(cancelMarkerPathFor(jobId), 'utf8').replace(/^\uFEFF/, ''));
    if (marker?.version !== AUDIOBOOK_CANCEL_MARKER_VERSION || marker.jobId !== jobId || typeof marker.ownerId !== 'string' || !marker.ownerId) {
      return { present: true, corrupt: true };
    }
    return { present: true, marker };
  } catch (error) {
    if (error?.code === 'ENOENT') return { present: false };
    logger.warn(`Unreadable cancellation marker for ${jobId}; withholding job output`);
    return { present: true, unreadable: true };
  }
};

const readJobStatus = (jobId) => {
  try {
    return readJob(jobId)?.status || null;
  } catch {
    return null;
  }
};

const createJobCancelledError = () => {
  const error = new Error("Audiobook job was cancelled by the owner");
  error.code = "AUDIOBOOK_JOB_CANCELLED";
  return error;
};

const createRenderSupersededError = (jobId, activeJobId) => {
  const error = new Error(
    `Audiobook render is now owned by another execution (job ${activeJobId}, this job ${jobId})`,
  );
  error.code = "AUDIOBOOK_RENDER_SUPERSEDED";
  return error;
};

const throwIfJobCancelled = (jobId) => {
  if (readJobStatus(jobId) === AUDIOBOOK_JOB_CANCELLED) {
    throw createJobCancelledError();
  }
};

/**
 * Worker-issued manifest mutations go through this wrapper so the tombstone
 * is rechecked INSIDE the serialized per-book lock: a cancellation filed
 * while the worker was yielding aborts the write instead of regressing a
 * cancelled render back to processing/completed. The final publication
 * additionally verifies execution ownership so an older worker can never
 * publish into a render claimed by an explicit retry.
 */
export const mutateOwnedManifestForJob = ({
  fileName,
  ownerId,
  jobId,
  renderId = null,
  checkOwnership: _checkOwnership = true,
  mutate,
}) =>
  mutateOwnedManifest({
    fileName,
    ownerId,
    mutate: (current) => {
      if (readAudiobookCancelMarker(jobId).present) {
        throw createJobCancelledError();
      }
      const targetRenderId = renderId || readJob(jobId)?.renderId;
      if (targetRenderId) {
        const activeJobId = current.renders?.[targetRenderId]?.activeJobId;
        if (activeJobId && activeJobId !== jobId) {
          throw createRenderSupersededError(jobId, activeJobId);
        }
      }
      return mutate(current);
    },
  });

/**
 * Shared worker-side cancellation persistence: render back to cancelled
 * (never over a legitimately committed completion) plus the cancelled job.
 */
const persistWorkerCancellation = async ({
  fileName,
  ownerId,
  renderId,
  jobId,
}) => {
  const cancelledAt = new Date().toISOString();
  logger.info(`Audiobook job ${jobId} cancelled; fencing late completion`);
  try {
    await mutateOwnedManifest({
      fileName,
      ownerId,
      mutate: (current) => {
        const active = current.renders?.[renderId];
        if (active?.status === 'completed' || (active?.activeJobId && active.activeJobId !== jobId)) return current;
        try {
          return cancelAudiobookRender(current, renderId, {
            jobId,
            reason: "Cancelled by owner",
          });
        } catch {
          return current;
        }
      },
    });
  } catch (manifestError) {
    logger.error(
      "Could not persist cancelled audiobook render:",
      manifestError,
    );
  }
  return persistJob(jobId, {
    ...readJob(jobId),
    status: AUDIOBOOK_JOB_CANCELLED,
    phase: AUDIOBOOK_JOB_CANCELLED,
    renderId,
    activeChapterId: null,
    playbackManifestUrl: playbackManifestUrlFor(fileName, renderId),
    error: null,
    cancelledAt,
  });
};

/**
 * Pure retry-race rule, unit-testable: while the render's previous execution
 * is still alive in this process, a retry must wait instead of sharing cache
 * output paths with the old worker.
 */
export const selectAudiobookRetryBlock = ({
  renderActiveJobId,
  isWorkerActive,
}) => {
  if (renderActiveJobId && isWorkerActive) {
    return "AUDIOBOOK_PREVIOUS_EXECUTION_ACTIVE";
  }
  return null;
};

const requestUserId = (req) => String(req.user?.userId || req.user?.id || "");
const isForeignManifest = (manifest, userId) =>
  !isOwnedAudiobookManifest(manifest, userId);

const jobPathFor = (jobId) =>
  path.join(JOB_DIR, `${safeCachePart(jobId)}.json`);

const persistJob = (jobId, job) => {
  const value = { ...job, jobId, updatedAt: new Date().toISOString() };
  generationJobs.set(jobId, value);
  try {
    const targetPath = jobPathFor(jobId);
    const temporaryPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
    fs.writeFileSync(temporaryPath, JSON.stringify(value, null, 2), "utf8");
    try {
      fs.renameSync(temporaryPath, targetPath);
    } catch (error) {
      if (!["EEXIST", "EPERM", "EACCES"].includes(error?.code)) throw error;
      fs.copyFileSync(temporaryPath, targetPath);
      fs.unlinkSync(temporaryPath);
    }
  } catch (err) {
    logger.warn(`Could not persist audiobook job ${jobId}: ${err.message}`);
  }
  return value;
};

const readJob = (jobId) => {
  const jobPath = jobPathFor(jobId);
  let job = null;
  if (fs.existsSync(jobPath)) {
    try {
      job = JSON.parse(
        fs.readFileSync(jobPath, "utf8").replace(/^\uFEFF/, ""),
      );
      generationJobs.set(jobId, job);
    } catch {
      // Fall through to the in-memory copy when a worker is replacing the file.
      job = generationJobs.get(jobId) || null;
    }
  } else {
    job = generationJobs.get(jobId) || null;
  }
  return applyAudiobookCancelMarker(jobId, job);
};

/**
 * Overlay the authoritative cancellation tombstone on every job read, so a
 * stale processing/completed job JSON written later by a worker can never be
 * observed as active or complete. Markers are never removed by normal retry.
 */
const applyAudiobookCancelMarker = (jobId, job) => {
  const state = readAudiobookCancelMarker(jobId);
  if (!state.present) return job;
  if (!job && !state.marker) return null;
  const base = job || { jobId, ownerId: state.marker.ownerId,
    renderId: state.marker.renderId, bookFileName: state.marker.bookFileName };
  // An execution-specific marker remains authoritative even if another retry
  // completes the same render later. Never resurrect this cancelled job.
  return { ...base, status: AUDIOBOOK_JOB_CANCELLED, phase: AUDIOBOOK_JOB_CANCELLED,
    url: undefined, legacyDownloadUrl: undefined,
    cancelledAt: state.marker?.cancelledAt || base.cancelledAt || null };
};

const getTTS = async () => {
  if (ephemeralHost) {
    throw new Error(
      "Run StudyPod locally to use Kokoro narration.",
    );
  }
  if (!KokoroTTS) {
    const pkg = "kokoro-js";
    const mod = await import(pkg);
    KokoroTTS = mod.KokoroTTS;
  }
  if (!tts) {
    logger.info("🔊 Initializing Kokoro TTS engine (first load)...");
    tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-ONNX", {
      dtype: "q8",
      device: "cpu",
    });
    logger.info("✅ Kokoro TTS engine ready");
  }
  return tts;
};

const normalizeTtsProvider = (provider, voice) => {
  if (
    provider === "mock" ||
    voice === "mock_narrator" ||
    process.env.AUDIOBOOK_TTS_PROVIDER === "mock"
  )
    return "mock";
  if (provider === "chatterbox") return "chatterbox";
  return "kokoro";
};

const assertProviderAvailable = async (provider) => {
  const chatterboxHealth =
    provider === "chatterbox"
      ? await getChatterboxHealth({ force: true })
      : null;
  const details = getProviderDetails(chatterboxHealth)[provider];
  if (!details?.available) {
    if (provider === "chatterbox") {
      if (!details?.configured) {
        throw new Error(
          "Chatterbox is not connected. Start the optional bridge and set AUDIOBOOK_CHATTERBOX_URL, for example http://127.0.0.1:4123.",
        );
      }
      if (details?.modelStatus === "loading") {
        throw new Error(
          "The expressive narrator is still warming up. Keep StudyPod open and try the sample again when it reports ready.",
        );
      }
      throw new Error(
        "The expressive narrator is connected but not ready. Warm up the engine before creating audio.",
      );
    }
    throw new Error(`TTS provider is unavailable: ${provider}`);
  }
};

const getNarrationProfile = (style = DEFAULT_NARRATION_STYLE) => {
  return NARRATION_PROFILES[style] || NARRATION_PROFILES.faithful;
};

const resolveVoiceForChapter = (voice, style, chapterIndex = 0) => {
  const profile = getNarrationProfile(style);
  if (voice === "immersive_narrator" || !voice)
    return profile.defaultVoice || "af_heart";
  if (voice !== "soothing_mix") return voice;
  const rotation = profile.chapterVoiceRotation || [
    profile.defaultVoice || "af_heart",
  ];
  return (
    rotation[chapterIndex % rotation.length] ||
    profile.defaultVoice ||
    "af_heart"
  );
};

const resolveVoiceForProvider = (
  requestedVoice,
  provider,
  style,
  chapterIndex = 0,
) => {
  if (provider === "mock") return "mock_narrator";
  if (provider === "chatterbox") {
    if (requestedVoice === "chatterbox_reference" && CHATTERBOX_REFERENCE_AUDIO)
      return "chatterbox_reference";
    return "chatterbox_default";
  }
  return resolveVoiceForChapter(requestedVoice, style, chapterIndex);
};

export const humanizeNarrationText = (text = "", framing = {}) =>
  prepareNarrationText(text, { includeTitle: false, ...framing });

const safeCachePart = (value = "part") =>
  String(value)
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(0, 100) || "part";

const playbackManifestUrlFor = (fileName, renderId = "") => {
  const suffix = renderId
    ? `?renderId=${encodeURIComponent(renderId)}`
    : "";
  return `/api/audiobook/books/${encodeURIComponent(fileName)}/playback-manifest${suffix}`;
};

const chapterAudioUrlFor = ({ fileName, renderId, chapterId }) =>
  `/api/audiobook/chapter-audio?file=${encodeURIComponent(fileName)}&renderId=${encodeURIComponent(renderId)}&chapterId=${encodeURIComponent(chapterId)}`;

const finalAudioUrlFor = ({ fileName, renderId }) =>
  `/api/audiobook/render-download?file=${encodeURIComponent(fileName)}&renderId=${encodeURIComponent(renderId)}`;

const createPublicPlaybackManifest = (manifest, renderId) =>
  buildPublicPlaybackManifest(manifest, {
    renderId,
    audioFileExists: (fileName) =>
      path.basename(String(fileName || "")) === fileName &&
      isUsableAudioFile(path.join(AUDIO_CACHE_DIR, fileName)),
    audioUrlFor: chapterAudioUrlFor,
    finalFileExists: (fileName) =>
      path.basename(String(fileName || "")) === fileName &&
      isUsableAudioFile(path.join(AUDIO_CACHE_DIR, fileName)),
    finalUrlFor: finalAudioUrlFor,
  });

const mutateOwnedManifest = ({ fileName, ownerId, mutate }) =>
  mutateAudiobookManifest({
    manifestDir: MANIFEST_DIR,
    fileName,
    ownerId,
    mutate,
  });

// A persisted pointer can outlive its worker (for example, after a process
// restart). Reconcile only terminal jobs whose full ownership tuple still
// matches the manifest pointer; unknown or live work must remain protected.
export const reconcileTerminalAudiobookActiveJob = async ({
  fileName,
  ownerId,
  renderId,
  jobId,
}) => {
  const isMatchingTerminalJob = (job) =>
    job &&
    job.ownerId === ownerId &&
    job.bookFileName === fileName &&
    job.renderId === renderId &&
    ["completed", "failed", AUDIOBOOK_JOB_CANCELLED].includes(job.status) &&
    !activeWorkerJobs.has(jobId);
  if (!fileName || !ownerId || !renderId || !jobId ||
      !isMatchingTerminalJob(readJob(jobId))) return false;

  let cleared = false;
  await mutateOwnedManifest({
    fileName,
    ownerId,
    mutate: (manifest) => {
      // Re-read and re-check inside the serialized owner-checked mutation.
      if (manifest.renders?.[renderId]?.activeJobId !== jobId ||
          !isMatchingTerminalJob(readJob(jobId))) return manifest;
      cleared = true;
      return {
        ...manifest,
        renders: {
          ...manifest.renders,
          [renderId]: { ...manifest.renders[renderId], activeJobId: null },
        },
      };
    },
  });
  return cleared;
};

/**
 * Split long text into TTS-safe chunks. Kokoro can fail on very long strings,
 * so this keeps generation bounded and makes failures easier to retry.
 */
export const chunkTextForTTS = (text, maxLen = 650) => {
  const cleaned = String(text || "").trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxLen) return [cleaned];

  const units = cleaned
    .split(/(?<=[.!?])\s+|\n{2,}/)
    .map((unit) => unit.trim())
    .filter(Boolean);
  const chunks = [];
  let current = "";

  const flush = () => {
    if (current.trim()) chunks.push(current.trim());
    current = "";
  };

  const appendWords = (unit) => {
    const words = unit.split(/\s+/).filter(Boolean);
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length > maxLen && current) flush();
      current = current ? `${current} ${word}` : word;
    }
  };

  for (const unit of units) {
    const candidate = current ? `${current} ${unit}` : unit;
    if (candidate.length <= maxLen) {
      current = candidate;
      continue;
    }

    flush();
    if (unit.length <= maxLen) {
      current = unit;
      continue;
    }

    const clauses = unit
      .split(/(?<=[,;:])\s+/)
      .map((clause) => clause.trim())
      .filter(Boolean);
    for (const clause of clauses) {
      if (clause.length > maxLen) {
        appendWords(clause);
      } else {
        const clauseCandidate = current ? `${current} ${clause}` : clause;
        if (clauseCandidate.length > maxLen && current) flush();
        current = current ? `${current} ${clause}` : clause;
      }
    }
  }

  flush();
  return chunks;
};

const buildWavHeader = ({
  dataSize,
  sampleRate = 16000,
  channels = 1,
  bitsPerSample = 16,
}) => {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);
  return header;
};

const estimateMockDuration = (text) => {
  const words = String(text || "")
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(2, Math.min(45, Math.ceil(words / 3.2)));
};

const writeMockWav = async (text, outputPath) => {
  const sampleRate = 16000;
  const durationSec = estimateMockDuration(text);
  const samples = sampleRate * durationSec;
  const pcm = Buffer.alloc(samples * 2);

  // Soft audible pulse instead of silence so browser/audio validators can prove playback.
  for (let i = 0; i < samples; i += 1) {
    const t = i / sampleRate;
    const envelope = i % sampleRate < sampleRate * 0.08 ? 1 : 0.18;
    const value = Math.sin(2 * Math.PI * 220 * t) * 6000 * envelope;
    pcm.writeInt16LE(
      Math.max(-32767, Math.min(32767, Math.round(value))),
      i * 2,
    );
  }

  fs.writeFileSync(
    outputPath,
    Buffer.concat([buildWavHeader({ dataSize: pcm.length, sampleRate }), pcm]),
  );
  const diagnosticDelayMs = Math.max(
    0,
    Math.min(2_000, Number(process.env.AUDIOBOOK_MOCK_TTS_DELAY_MS || 0)),
  );
  if (diagnosticDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, diagnosticDelayMs));
  }
  return outputPath;
};

/**
 * Concatenate WAV files through FFmpeg instead of loading the full audiobook
 * into a Node Buffer. RF64 output removes the classic 4 GB WAV ceiling and
 * lets very long chapters be assembled safely on disk.
 */
export const concatWavFiles = async (
  inputPaths,
  outputPath,
  { silenceMs = 0, silenceAfterMs = [], cancelJobId = null } = {},
) => {
  const normalizedPaths = inputPaths.map((input) =>
    typeof input === "string" ? input : input.path,
  );
  if (normalizedPaths.length === 0)
    throw new Error("No WAV files to concatenate");

  const pauseDurations = normalizedPaths.map((_, index) => {
    if (index >= normalizedPaths.length - 1) return 0;
    const requested =
      Array.isArray(silenceAfterMs) &&
      Number.isFinite(Number(silenceAfterMs[index]))
        ? Number(silenceAfterMs[index])
        : Number(silenceMs || 0);
    return Math.max(0, Math.round(requested));
  });

  if (normalizedPaths.length === 1 && pauseDurations[0] <= 0) {
    fs.copyFileSync(normalizedPaths[0], outputPath);
    return;
  }

  const header = Buffer.alloc(44);
  const descriptor = fs.openSync(normalizedPaths[0], "r");
  try {
    const bytesRead = fs.readSync(descriptor, header, 0, header.length, 0);
    if (
      bytesRead < header.length ||
      header.toString("ascii", 0, 4) !== "RIFF"
    ) {
      throw new Error(
        `Invalid WAV input: ${path.basename(normalizedPaths[0])}`,
      );
    }
  } finally {
    fs.closeSync(descriptor);
  }

  const sampleRate = header.readUInt32LE(24);
  const channels = header.readUInt16LE(22);
  const bitsPerSample = header.readUInt16LE(34);
  const bytesPerSecond = sampleRate * channels * (bitsPerSample / 8);
  const frameSize = channels * (bitsPerSample / 8);
  const suffix = `${Date.now()}_${process.pid}`;
  const listPath = path.join(TEMP_DIR, `wav_concat_${suffix}.txt`);
  const silencePaths = new Map();
  const entries = [];

  const getSilencePath = (durationMs) => {
    if (durationMs <= 0) return null;
    if (silencePaths.has(durationMs)) return silencePaths.get(durationMs);
    const silenceBytes =
      Math.floor((bytesPerSecond * durationMs) / 1000 / frameSize) * frameSize;
    const silencePath = path.join(
      TEMP_DIR,
      `wav_silence_${suffix}_${durationMs}.wav`,
    );
    fs.writeFileSync(
      silencePath,
      Buffer.concat([
        buildWavHeader({
          dataSize: silenceBytes,
          sampleRate,
          channels,
          bitsPerSample,
        }),
        Buffer.alloc(silenceBytes),
      ]),
    );
    silencePaths.set(durationMs, silencePath);
    return silencePath;
  };

  try {
    normalizedPaths.forEach((inputPath, index) => {
      entries.push(`file '${escapeFfmpegConcatPath(path.resolve(inputPath))}'`);
      const silencePath = getSilencePath(pauseDurations[index]);
      if (silencePath)
        entries.push(
          `file '${escapeFfmpegConcatPath(path.resolve(silencePath))}'`,
        );
    });
    fs.writeFileSync(listPath, `${entries.join("\n")}\n`, "utf8");

    await execFileCancellable(
      "ffmpeg",
      [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listPath,
        "-c:a",
        "pcm_s16le",
        "-rf64",
        "auto",
        outputPath,
      ],
      { jobId: cancelJobId, cleanupPath: outputPath },
    );
  } finally {
    try {
      fs.unlinkSync(listPath);
    } catch (_) {}
    for (const silencePath of silencePaths.values()) {
      try {
        fs.unlinkSync(silencePath);
      } catch (_) {}
    }
  }
};

const escapeFfmpegConcatPath = (filePath) =>
  filePath.replace(/\\/g, "/").replace(/'/g, "'\\''");

const encodeFullAudiobook = async ({
  chapterTitles,
  chapterPaths,
  outputPath,
  format = "mp3",
  chapterPauseMs = 1_000,
  cancelJobId = null,
}) => {
  if (chapterPaths.length === 0)
    throw new Error("No chapter audio available for encoding");
  const suffix = randomUUID();
  const listPath = path.join(TEMP_DIR, `audiobook_concat_${suffix}.txt`);
  const silencePath = path.join(TEMP_DIR, `audiobook_silence_${suffix}.wav`);
  const metadataPath = listPath + '.ffmeta';
  const temporaryNormalizedPaths = [];
  const normalizedChapterPaths = [];

  try {
    for (let index = 0; index < chapterPaths.length; index += 1) {
      const chapterPath = chapterPaths[index];
      if (isCanonicalAudiobookWav(chapterPath)) {
        normalizedChapterPaths.push(chapterPath);
        continue;
      }

      const normalizedPath = path.join(
        TEMP_DIR,
        `audiobook_chapter_${suffix}_${index}.wav`,
      );
      await execFileCancellable(
        "ffmpeg",
        canonicalAudiobookWavArgs({
          inputPath: chapterPath,
          outputPath: normalizedPath,
        }),
        { jobId: cancelJobId, cleanupPath: normalizedPath },
      );
      temporaryNormalizedPaths.push(normalizedPath);
      normalizedChapterPaths.push(normalizedPath);
    }

    const sampleRate = 24_000;
    const channels = 1;
    const bitsPerSample = 16;
    const bytesPerSecond = sampleRate * channels * (bitsPerSample / 8);
    const silenceBytes = Math.max(
      0,
      Math.round((bytesPerSecond * chapterPauseMs) / 1000),
    );
    fs.writeFileSync(
      silencePath,
      Buffer.concat([
        buildWavHeader({
          dataSize: silenceBytes,
          sampleRate,
          channels,
          bitsPerSample,
        }),
        Buffer.alloc(silenceBytes),
      ]),
    );

    const entries = [];
    normalizedChapterPaths.forEach((chapterPath, index) => {
      entries.push(
        `file '${escapeFfmpegConcatPath(path.resolve(chapterPath))}'`,
      );
      if (chapterPauseMs > 0 && index < normalizedChapterPaths.length - 1) {
        entries.push(
          `file '${escapeFfmpegConcatPath(path.resolve(silencePath))}'`,
        );
      }
    });
    if (format !== "wav") {
      fs.writeFileSync(
        metadataPath,
        audiobookChapterMetadata(
          chapterTitles,
          normalizedChapterPaths.map(wavDurationSeconds),
          chapterPauseMs,
        ),
        "utf8",
      );
    }
    fs.writeFileSync(listPath, `${entries.join("\n")}\n`, "utf8");

    const normalizedFormat = ["mp3", "m4b", "wav"].includes(format)
      ? format
      : "mp3";
    await execFileCancellable(
      "ffmpeg",
      finalAudiobookEncodingArgs({
        metadataPath,
        listPath,
        outputPath,
        format: normalizedFormat,
      }),
      { jobId: cancelJobId, cleanupPath: outputPath },
    );
    return normalizedFormat;
  } finally {
    try {
      fs.unlinkSync(metadataPath);
    } catch (_) {}
    try {
      fs.unlinkSync(listPath);
    } catch (_) {}
    try {
      fs.unlinkSync(silencePath);
    } catch (_) {}
    for (const normalizedPath of temporaryNormalizedPaths) {
      try {
        fs.unlinkSync(normalizedPath);
      } catch (_) {}
    }
  }
};

const generateChatterboxChunk = async ({
  text,
  voice,
  outputPath,
  settings,
}) => {
  const speed = Math.max(0.75, Math.min(1.25, Number(settings.speed || 1)));
  const response = await fetch(`${CHATTERBOX_BASE_URL}/v1/audio/speech`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...getChatterboxHeaders() },
    body: JSON.stringify({
      text,
      voice,
      speed,
      exaggeration: settings.exaggeration ?? 0.55,
      cfg_weight: settings.cfgWeight ?? 0.4,
      use_reference_voice: voice === "chatterbox_reference",
      reference_audio_path:
        voice === "chatterbox_reference"
          ? CHATTERBOX_REFERENCE_AUDIO || undefined
          : undefined,
      output_format: "wav",
    }),
    signal: AbortSignal.timeout(
      Number(process.env.AUDIOBOOK_CHATTERBOX_TIMEOUT_MS || 300_000),
    ),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Chatterbox bridge failed (${response.status}): ${detail.slice(0, 500)}`,
    );
  }

  const audio = Buffer.from(await response.arrayBuffer());
  if (
    audio.length < 44 ||
    audio.toString("ascii", 0, 4) !== "RIFF" ||
    audio.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("Chatterbox bridge returned invalid WAV audio");
  }

  const requiresTempoAdjustment = Math.abs(speed - 1) > 0.01;
  const rawPath = requiresTempoAdjustment
    ? outputPath.replace(/\.wav$/i, ".raw.wav")
    : outputPath;
  fs.writeFileSync(rawPath, audio);
  if (requiresTempoAdjustment) {
    try {
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-i",
          rawPath,
          "-filter:a",
          `atempo=${speed.toFixed(3)}`,
          "-c:a",
          "pcm_s16le",
          outputPath,
        ],
        { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      );
    } finally {
      try {
        fs.unlinkSync(rawPath);
      } catch (_) {}
    }
  }
  return outputPath;
};

const generateChunkedAudio = async ({
  engine,
  text,
  voice,
  cachePath,
  provider,
  style = DEFAULT_NARRATION_STYLE,
  analysis = null,
  pronunciations = [],
  framingText = "",
  outroText = "",
  onProgress,
  cancelJobId = null,
}) => {
  const resolvedStyle = resolveLiteraryPreset(style, analysis);
  const profile = getNarrationProfile(resolvedStyle);
  const normalizedProvider = normalizeTtsProvider(provider, voice);
  await assertProviderAvailable(normalizedProvider);
  const narrationText = humanizeNarrationText(text, { framingText, outroText });
  let segments = buildNarrationSegments(narrationText, {
    requestedPreset: resolvedStyle,
    analysis,
    pronunciations,
    maxLength: profile.maxChunkLength,
  });
  if (segments.length === 0) throw new Error("No text available for TTS");

  if (normalizedProvider === "mock") {
    await awaitAudiobookSpeechWithCancellation(
      () => cancelJobId && throwIfJobCancelled(cancelJobId),
      () => writeMockWav(
        segments.map((segment) => segment.text).join(" "),
        cachePath,
      ),
    );
    await onProgress?.({
      completedChunks: 1,
      totalChunks: 1,
      cachedChunks: 0,
      activeSegmentKind: segments[0]?.kind,
    });
    return cachePath;
  }

  if (normalizedProvider === "kokoro") {
    segments = await prepareKokoroSegments(engine, segments, { voice });
  }

  const generateSegment = async (segment, outputPath) => {
    const settings = {
      speed: segment.speedMultiplier,
      exaggeration: segment.exaggeration,
      cfgWeight: segment.cfgWeight,
    };
    if (normalizedProvider === "chatterbox") {
      return generateChatterboxChunk({
        text: segment.text,
        voice,
        outputPath,
        settings,
      });
    }
    const audio = await generateKokoroAudio(engine, segment.text, {
      voice,
      speed: settings.speed,
    });
    await audio.save(outputPath);
    return outputPath;
  };

  if (segments.length === 1) {
    if (!fs.existsSync(cachePath) || fs.statSync(cachePath).size < 44) {
      const rawPath = cachePath.replace(".wav", "_raw.wav");
      try {
        await awaitAudiobookSpeechWithCancellation(
          () => cancelJobId && throwIfJobCancelled(cancelJobId),
          () => generateSegment(segments[0], rawPath),
        );
        if (cancelJobId) throwIfJobCancelled(cancelJobId);
        await execFileCancellable(
          "ffmpeg",
          canonicalAudiobookWavArgs({
            inputPath: rawPath,
            outputPath: cachePath,
          }),
          { jobId: cancelJobId, cleanupPath: cachePath },
        );
      } finally {
        try {
          fs.unlinkSync(rawPath);
        } catch (_) {}
      }
    }
    await onProgress?.({
      completedChunks: 1,
      totalChunks: 1,
      cachedChunks: 0,
      activeSegmentKind: segments[0].kind,
    });
    return cachePath;
  }

  logger.info(
    `  📎 Directing ${segments.length} semantic ${normalizedProvider} narration segments (${resolvedStyle})...`,
  );
  const chunkPaths = [];
  let cachedChunks = 0;
  for (let i = 0; i < segments.length; i += 1) {
    const chunkPath = cachePath.replace(".wav", `_segment${i}.wav`);
    const usableCachedChunk =
      fs.existsSync(chunkPath) && fs.statSync(chunkPath).size >= 44;
    if (usableCachedChunk) {
      cachedChunks += 1;
    } else {
      await awaitAudiobookSpeechWithCancellation(
        () => cancelJobId && throwIfJobCancelled(cancelJobId),
        () => generateSegment(segments[i], chunkPath),
      );
    }
    chunkPaths.push(chunkPath);
    await onProgress?.({
      completedChunks: i + 1,
      totalChunks: segments.length,
      cachedChunks,
      activeSegmentKind: segments[i].kind,
    });
  }

  let assembled = false;
  try {
    await concatWavFiles(chunkPaths, cachePath, {
      silenceAfterMs: segments.map((segment) => segment.pauseAfterMs),
      cancelJobId,
    });
    assembled = true;
  } finally {
    if (assembled) {
      for (const chunkPath of chunkPaths) {
        try {
          fs.unlinkSync(chunkPath);
        } catch (_) {}
      }
    }
  }
  return cachePath;
};

const extractAndPersistBook = async ({
  permanentPath,
  fileName,
  source,
  ownerId,
}) => {
  const previousManifest = loadBookManifest(MANIFEST_DIR, fileName);
  const extraction = await extractBookFromFile(permanentPath, fileName);
  const book = buildBookResponse({
    fileName,
    permanentPath,
    extraction,
    source,
  });
  book.manifest.ownerId = ownerId;

  const previousChapterById = new Map(
    (previousManifest?.chapters || []).map((chapter) => [
      String(chapter.id),
      chapter,
    ]),
  );
  const unchangedBook = Boolean(
    previousManifest &&
      !isForeignManifest(previousManifest, ownerId) &&
      previousManifest.chapters?.length === book.manifest.chapters.length &&
      book.manifest.chapters.every((chapter) => {
        const previousChapter = previousChapterById.get(String(chapter.id));
        return (
          previousChapter &&
          previousChapter.contentHash &&
          previousChapter.contentHash === chapter.contentHash
        );
      }),
  );
  if (unchangedBook) {
    book.manifest.createdAt =
      previousManifest.createdAt || book.manifest.createdAt;
    book.manifest.renders = previousManifest.renders || {};
    book.manifest.activeRenderId = previousManifest.activeRenderId || null;
    book.manifest.listenerState =
      previousManifest.listenerState || book.manifest.listenerState;
    book.manifest.bookmarks = previousManifest.bookmarks || [];
  }

  if (!book.content || book.content.length < 2) {
    throw new Error(
      "Book contains no extractable text. Scanned PDFs may need OCR before audiobook generation.",
    );
  }

  const narrationDirection = analyzeLiteraryDirection({
    title: book.title,
    author: book.author,
    description: book.description,
    text: book.content,
  });
  const pronunciationCandidates = extractPronunciationCandidates({
    title: book.title,
    author: book.author,
    chapters: book.manifest.chapters,
    text: book.content,
  });
  book.manifest.narrationDirection = narrationDirection;
  book.manifest.pronunciationCandidates = pronunciationCandidates;

  await saveBookManifestAsync(MANIFEST_DIR, book.manifest);
  const { manifest: _privateManifest, ...publicBook } = book;
  return {
    ...publicBook,
    narrationDirection,
    pronunciationCandidates,
    manifestAvailable: true,
  };
};

const getChapterText = async (fileName, chapterId, ownerId) => {
  const manifest = loadBookManifest(MANIFEST_DIR, fileName);
  if (!isOwnedAudiobookManifest(manifest, ownerId)) {
    const error = new Error("Book not found. Import it through Audiobook Studio to establish ownership.");
    error.code = "AUDIOBOOK_NOT_FOUND";
    throw error;
  }
  const text = getChapterTextFromManifest(manifest, chapterId);
  const chapter = manifest.chapters?.find((entry) => entry.id === chapterId);
  return { text, title: chapter?.title || chapterId, chapter, manifest };
};

// ─── DIAGNOSTICS ───────────────────────────────────────────────────────────────

router.get("/health", async (req, res) => {
  const chatterboxHealth = await getChatterboxHealth();
  res.json({
    status: "ok",
    pipelineVersion: AUDIOBOOK_PIPELINE_VERSION,
    mode: normalizeTtsProvider(
      process.env.AUDIOBOOK_TTS_PROVIDER || "kokoro",
      null,
    ),
    supportedExtensions: SUPPORTED_BOOK_EXTENSIONS,
    maxUploadMB: Math.round(MAX_BOOK_UPLOAD_BYTES / (1024 * 1024)),
    directories: {
      uploads: fs.existsSync(UPLOADS_DIR),
      cache: fs.existsSync(AUDIO_CACHE_DIR),
      manifests: fs.existsSync(MANIFEST_DIR),
      jobs: fs.existsSync(JOB_DIR),
    },
    voices: AVAILABLE_VOICES,
    voiceDetails: VOICE_DETAILS,
    narrationProfiles: NARRATION_PROFILES,
    literaryPresets: LITERARY_PRESETS,
    providers: getProviderDetails(chatterboxHealth),
    defaultNarrationStyle: DEFAULT_NARRATION_STYLE,
    capabilities: audiobookRuntimeCapabilities,
    authMethod: req.user?.authMethod || "unknown",
  });
});

// ─── BOOK INGESTION ────────────────────────────────────────────────────────────

router.post(
  "/extract",
  requireAudiobookWrite,
  requireRuntime,
  upload.single("file"),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: "No file uploaded" });
      const book = await extractUploadedBook({
        file: req.file,
        persistOption: req.query.persist,
        uploadsDir: UPLOADS_DIR,
        ownerId: requestUserId(req),
        persistBook: extractAndPersistBook,
      });
      logger.info(
        `  ✅ Extracted ${book.stats.charCount} chars, ${book.stats.chapterCount} chapters from "${book.title}"`,
      );
      res.json(book);
    } catch (err) {
      // Error properties are not enumerable, so logging the Error itself hides
      // the failure as {}. Keep diagnostics useful without logging book text,
      // filenames, paths, or arbitrary parser messages.
      logger.error("Book extraction failed:", {
        name: ["Error", "TypeError", "ReferenceError", "SyntaxError", "RangeError"].includes(err?.name)
          ? err.name
          : "Error",
        code: ["EACCES", "EPERM", "ENOENT", "ENOSPC", "EBUSY", "EIO", "EMFILE", "ENFILE", "EROFS", "EISDIR", "ENOTDIR"].includes(err?.code)
          ? err.code
          : "UNCLASSIFIED",
      });
      res.status(err.status === 400 ? 400 : 500).json({
        error: err.status === 400 ? err.message : "Book extraction failed",
      });
    }
  },
);

// ─── METADATA ─────────────────────────────────────────────────────────────────

router.get("/meta", requireRuntime, async (req, res) => {
  try {
    const ownerId = requestUserId(req);
    const fileName = sanitizeFileName(req.query.file || "phaedrus.epub");
    const manifest = loadBookManifest(MANIFEST_DIR, fileName);
    if (isForeignManifest(manifest, ownerId)) {
      return res.status(404).json({ error: "File not found" });
    }
    if (manifest) {
      return res.json({
        schemaVersion: manifest.schemaVersion,
        title: manifest.title,
        author: manifest.author,
        description: manifest.description,
        format: manifest.format,
        stats: manifest.stats,
        structure: manifest.structure || null,
        activeRenderId: manifest.activeRenderId || null,
        narrationDirection: manifest.narrationDirection,
        pronunciationCandidates: manifest.pronunciationCandidates || [],
        chapters: manifest.chapters.map((chapter, index) => ({
          id: chapter.id,
          title: chapter.title || `Chapter ${index + 1}`,
          href: chapter.href,
          order: chapter.order || index + 1,
          charCount: chapter.text?.length || 0,
          narrationCharCount: chapter.narrationText?.length || 0,
          wordCount: chapter.wordCount || 0,
          pageStart: chapter.pageStart,
          pageEnd: chapter.pageEnd,
          sectionKind: chapter.sectionKind || "chapter",
          level: chapter.level || 1,
          parentId: chapter.parentId || null,
          narratable: chapter.narratable !== false,
          contentHash: chapter.contentHash,
          hasText: !!chapter.text,
        })),
      });
    }

    const filePath = path.join(UPLOADS_DIR, fileName);
    if (!fs.existsSync(filePath))
      return res.status(404).json({ error: "File not found" });

    if (path.extname(fileName).toLowerCase() === ".epub") {
      const epub = await parseEpub(filePath);
      const metadata = epub.metadata;
      const chapters = getChaptersWithTitles(epub);
      return res.json({
        title: metadata.title,
        author: metadata.creator,
        description: metadata.description,
        format: "epub",
        chapters,
      });
    }

    const book = await extractAndPersistBook({
      permanentPath: filePath,
      fileName,
      source: "local-file-meta",
      ownerId,
    });
    res.json(book);
  } catch (err) {
    logger.error("Audiobook metadata lookup failed:", err);
    res.status(500).json({ error: "Could not read book metadata" });
  }
});

// ─── PROGRESSIVE PLAYBACK, PROGRESS & BOOKMARKS ───────────────────────────────

const audiobookAudioMutationAdmission = createAudiobookAdmissionGuard({
  ownerFor: requestUserId, fileFor: sanitizeFileName,
  rawFileFor: (req) => req.params.fileName ?? req.body?.fileName,
});
const listOwnedBookJobs = (fileName, ownerId) => {
  const ids = new Set(generationJobs.keys());
  for (const entry of fs.readdirSync(JOB_DIR)) {
    if (entry.endsWith(".json") && !entry.endsWith(".cancelled.json")) ids.add(entry.slice(0, -5));
  }
  return [...ids].map((jobId) => ({ jobId, job: readJob(jobId) }))
    .filter(({ job }) => job?.ownerId === ownerId && job?.bookFileName === fileName);
};
router.delete("/books/:fileName", requireAudiobookWrite, requireRuntime, audiobookAudioMutationAdmission,
  createDeleteAudiobookBookHandler({
    requestUserId, uploadsDir: UPLOADS_DIR, manifestDir: MANIFEST_DIR, audioCacheDir: AUDIO_CACHE_DIR,
    listBookJobs: listOwnedBookJobs, readJob, isWorkerActive: (jobId) => activeWorkerJobs.has(jobId),
    writeCancelMarker: writeAudiobookCancelMarker, logger,
  }),
);
router.delete("/books/:fileName/audio", requireAudiobookWrite, requireRuntime, audiobookAudioMutationAdmission,
  createDeleteAudiobookAudioHandler({
    requestUserId, sanitizeFileName, mutateOwnedManifest,
    readJob, isWorkerActive: (jobId) => activeWorkerJobs.has(jobId),
    listBookJobs: listOwnedBookJobs,
    writeCancelMarker: writeAudiobookCancelMarker,
    removeAudioFile: (fileName) => {
      if (path.basename(fileName) !== fileName) throw new Error("Invalid audio filename");
      try { fs.unlinkSync(path.join(AUDIO_CACHE_DIR, fileName)); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }, logger,
  }),
);

router.get(
  "/books/:fileName/playback-manifest",
  requireRuntime,
  async (req, res) => {
    const ownerId = requestUserId(req);
    const fileName = sanitizeFileName(req.params.fileName || "");
    const manifest = loadBookManifest(MANIFEST_DIR, fileName);
    if (!manifest || isForeignManifest(manifest, ownerId)) {
      return res.status(404).json({ error: "Book not found" });
    }
    const renderId = String(req.query.renderId || "").trim() || manifest.activeRenderId || undefined;
    const activeJobId = renderId && manifest.renders?.[renderId]?.activeJobId;
    if (activeJobId && await reconcileTerminalAudiobookActiveJob({
      fileName, ownerId, renderId, jobId: activeJobId,
    })) {
      // Read the serialized manifest again so the response reflects the
      // reconciled pointer after reload as well as in this request.
      const refreshed = loadBookManifest(MANIFEST_DIR, fileName);
      if (refreshed && !isForeignManifest(refreshed, ownerId)) {
        res.setHeader("Cache-Control", "no-store");
        return res.json(createPublicPlaybackManifest(refreshed, renderId));
      }
    }
    res.setHeader("Cache-Control", "no-store");
    return res.json(createPublicPlaybackManifest(manifest, renderId));
  },
);

router.get("/books/:fileName/narration/:chapterId", requireRuntime,
  createAudiobookNarrationReadHandler({
    requestUserId, loadManifest: (fileName) => loadBookManifest(MANIFEST_DIR, fileName),
  }),
);

router.get("/chapter-audio", requireRuntime, (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  const ownerId = requestUserId(req);
  const fileName = sanitizeFileName(req.query.file || "");
  const renderId = String(req.query.renderId || "").trim();
  const chapterId = String(req.query.chapterId || "").trim();
  const manifest = loadBookManifest(MANIFEST_DIR, fileName);
  if (!manifest || isForeignManifest(manifest, ownerId)) {
    return res.status(404).json({ error: "Book not found" });
  }
  const render = manifest.renders?.[renderId];
  const renderedChapter = render?.chapters?.[chapterId];
  const audioFileName = renderedChapter?.audioFileName;
  if (
    renderedChapter?.status !== "completed" ||
    !audioFileName ||
    path.basename(audioFileName) !== audioFileName
  ) {
    return res.status(404).json({ error: "Chapter audio is not ready" });
  }
  const audioPath = path.join(AUDIO_CACHE_DIR, audioFileName);
  if (!isUsableAudioFile(audioPath)) {
    return res.status(404).json({ error: "Chapter audio is not ready" });
  }
  const compactAsset = resolveCompactChapterPlaybackAsset({
    render,
    chapterId,
    cacheDir: AUDIO_CACHE_DIR,
    isUsableAudioFile,
  });
  const playbackPath = compactAsset?.filePath || audioPath;
  res.setHeader("Content-Type", compactAsset?.contentType || "audio/wav");
  res.setHeader("Accept-Ranges", "bytes");
  return res.sendFile(playbackPath);
});

router.get("/render-download", requireRuntime, (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  const ownerId = requestUserId(req);
  const fileName = sanitizeFileName(req.query.file || "");
  const renderId = String(req.query.renderId || "").trim();
  const manifest = loadBookManifest(MANIFEST_DIR, fileName);
  if (!manifest || isForeignManifest(manifest, ownerId)) {
    return res.status(404).json({ error: "Book not found" });
  }
  const final = manifest.renders?.[renderId]?.final;
  const finalFileName = final?.fileName;
  if (
    final?.status !== "completed" ||
    !finalFileName ||
    path.basename(finalFileName) !== finalFileName
  ) {
    return res.status(404).json({ error: "Audiobook export is not ready" });
  }
  const finalPath = path.join(AUDIO_CACHE_DIR, finalFileName);
  if (!isUsableAudioFile(finalPath)) {
    return res.status(404).json({ error: "Audiobook export is not ready" });
  }
  return res.download(finalPath);
});

router.put(
  "/books/:fileName/progress",
  requireAudiobookWrite,
  requireRuntime,
  async (req, res) => {
    const ownerId = requestUserId(req);
    const fileName = sanitizeFileName(req.params.fileName || "");
    const completedChapterIds = Array.isArray(req.body?.completedChapterIds)
      ? req.body.completedChapterIds.slice(0, 1_000)
      : undefined;
    try {
      const manifest = await mutateOwnedManifest({
        fileName,
        ownerId,
        mutate: (current) => {
          if (!current.renders?.[req.body?.renderId]) {
            throw Object.assign(new Error("Audio was removed"), { code: "AUDIOBOOK_MANIFEST_NOT_FOUND" });
          }
          return updateAudiobookListenerState(current, {
            renderId: req.body?.renderId,
            currentChapterId:
              req.body?.currentChapterId ?? req.body?.chapterId ?? null,
            currentTimeSeconds: req.body?.currentTimeSeconds,
            chapterDurationSeconds: req.body?.chapterDurationSeconds,
            playbackRate: req.body?.playbackRate,
            ...(completedChapterIds ? { completedChapterIds } : {}),
          });
        },
      });
      res.setHeader("Cache-Control", "no-store");
      return res.json({ listenerState: manifest.listenerState });
    } catch (error) {
      if (
        error?.code === "AUDIOBOOK_MANIFEST_NOT_FOUND" ||
        error?.code === "AUDIOBOOK_MANIFEST_FORBIDDEN"
      ) {
        return res.status(404).json({ error: "Book not found" });
      }
      logger.error("Could not persist audiobook progress:", error);
      return res.status(500).json({ error: "Could not save audiobook progress" });
    }
  },
);

router.post(
  "/books/:fileName/bookmarks",
  requireAudiobookWrite,
  requireRuntime,
  async (req, res) => {
    const ownerId = requestUserId(req);
    const fileName = sanitizeFileName(req.params.fileName || "");
    const chapterId = String(req.body?.chapterId || "").trim();
    if (!chapterId) {
      return res.status(400).json({ error: "chapterId is required" });
    }
    try {
      let createdBookmark = null;
      const manifest = await mutateOwnedManifest({
        fileName,
        ownerId,
        mutate: (current) => {
          if (!current.activeRenderId || !current.renders?.[current.activeRenderId]) {
            throw Object.assign(new Error("Audio was removed"), { code: "AUDIOBOOK_MANIFEST_NOT_FOUND" });
          }
          const added = addAudiobookBookmark(current, {
            chapterId,
            timeSeconds: req.body?.timeSeconds,
            label: req.body?.label,
          });
          createdBookmark = added.bookmark;
          return added.manifest;
        },
      });
      return res.status(201).json({
        bookmark: createdBookmark,
        bookmarks: manifest.bookmarks,
      });
    } catch (error) {
      if (
        error?.code === "AUDIOBOOK_MANIFEST_NOT_FOUND" ||
        error?.code === "AUDIOBOOK_MANIFEST_FORBIDDEN"
      ) {
        return res.status(404).json({ error: "Book not found" });
      }
      if (/chapter is not in this book/i.test(String(error?.message || ""))) {
        return res.status(400).json({ error: "Bookmark chapter is invalid" });
      }
      logger.error("Could not create audiobook bookmark:", error);
      return res.status(500).json({ error: "Could not create bookmark" });
    }
  },
);

router.delete(
  "/books/:fileName/bookmarks/:bookmarkId",
  requireAudiobookWrite,
  requireRuntime,
  async (req, res) => {
    const ownerId = requestUserId(req);
    const fileName = sanitizeFileName(req.params.fileName || "");
    const bookmarkId = String(req.params.bookmarkId || "").trim();
    try {
      const manifest = await mutateOwnedManifest({
        fileName,
        ownerId,
        mutate: (current) => removeAudiobookBookmark(current, bookmarkId),
      });
      return res.json({ bookmarks: manifest.bookmarks });
    } catch (error) {
      if (
        error?.code === "AUDIOBOOK_MANIFEST_NOT_FOUND" ||
        error?.code === "AUDIOBOOK_MANIFEST_FORBIDDEN"
      ) {
        return res.status(404).json({ error: "Book not found" });
      }
      logger.error("Could not remove audiobook bookmark:", error);
      return res.status(500).json({ error: "Could not remove bookmark" });
    }
  },
);

// ─── VOICES ───────────────────────────────────────────────────────────────────

router.get("/voices", async (_req, res) => {
  // Do not load the heavy Kokoro model just to draw the UI.
  const chatterboxHealth = await getChatterboxHealth();
  res.json({
    voices: AVAILABLE_VOICES,
    voiceDetails: VOICE_DETAILS,
    narrationProfiles: NARRATION_PROFILES,
    literaryPresets: LITERARY_PRESETS,
    providers: getProviderDetails(chatterboxHealth),
    defaultNarrationStyle: DEFAULT_NARRATION_STYLE,
    recommendedVoice: "immersive_narrator",
    capabilities: audiobookRuntimeCapabilities,
  });
});

router.post(
  "/providers/chatterbox/warmup",
  requireAudiobookWrite,
  requireRuntime,
  async (_req, res) => {
    if (!CHATTERBOX_BASE_URL) {
      return res.status(503).json({
        error: "Chatterbox is not configured",
        code: "CHATTERBOX_NOT_CONFIGURED",
      });
    }
    try {
      const response = await fetch(`${CHATTERBOX_BASE_URL}/warmup`, {
        method: "POST",
        headers: getChatterboxHeaders(),
        signal: AbortSignal.timeout(5_000),
      });
      const payload = await response.json().catch(() => ({}));
      chatterboxHealthCache = { checkedAt: 0, value: null };
      if (!response.ok) {
        return res
          .status(502)
          .json({ error: "Chatterbox warmup failed", details: payload });
      }
      return res.status(202).json(payload);
    } catch {
      return res.status(502).json({ error: "Could not reach Chatterbox" });
    }
  },
);

// ─── GENERATE CHAPTER AUDIO ──────────────────────────────────────────────────

router.get(
  "/generate/:id",
  requireAudiobookWrite,
  requireRuntime,
  async (req, res) => {
    try {
      const ownerId = requestUserId(req);
      const fileName = sanitizeFileName(req.query.file || "phaedrus.epub");
      const chapterId = req.params.id;
      const requestedVoice = req.query.voice || "immersive_narrator";
      const requestedStyle = req.query.style || DEFAULT_NARRATION_STYLE;
      const provider = normalizeTtsProvider(
        req.query.provider || process.env.AUDIOBOOK_TTS_PROVIDER || "kokoro",
        requestedVoice,
      );
      await assertProviderAvailable(provider);

      const filePath = path.join(UPLOADS_DIR, fileName);
      const manifest = loadBookManifest(MANIFEST_DIR, fileName);
      if (isForeignManifest(manifest, ownerId)) {
        return res.status(404).json({ error: `Book not found: ${fileName}` });
      }
      if (!fs.existsSync(filePath) && !manifest) {
        return res.status(404).json({ error: `Book not found: ${fileName}` });
      }

      const chapter = await getChapterText(fileName, chapterId, ownerId);
      if (!chapter.text || chapter.text.length < 2)
        return res
          .status(400)
          .json({ error: "Chapter has no extractable text" });
      const analysis = chapter.manifest?.narrationDirection || null;
      const style = resolveLiteraryPreset(requestedStyle, analysis);
      const voice = resolveVoiceForProvider(requestedVoice, provider, style, 0);
      const pronunciations = resolvePronunciationEntries(chapter.text, []);
      const narrationSignature = createNarrationSignature({
        requestedPreset: requestedStyle,
        analysis,
        pronunciations,
        voice,
        provider,
      });
      const cacheKey = chapterCacheKeyFor({
        fileName,
        pipelineVersion: AUDIOBOOK_PIPELINE_VERSION,
        chapterId,
        voice,
        provider,
        narrationSignature,
        contentHash: chapter.chapter?.contentHash,
      });
      const cachePath = path.join(AUDIO_CACHE_DIR, cacheKey);

      if (!fs.existsSync(cachePath) || fs.statSync(cachePath).size < 44) {
        logger.info(
          `🔊 Generating audio for "${chapter.title}" of "${fileName}" with voice "${voice}" via ${provider} (${style})`,
        );
        const engine = provider === "kokoro" ? await getTTS() : null;
        await generateChunkedAudio({
          engine,
          text: chapter.text,
          voice,
          cachePath,
          provider,
          style,
          analysis,
          pronunciations,
        });
        logger.info(`  ✅ Chapter audio saved: ${cacheKey}`);
      }

      res.setHeader("Content-Type", "audio/wav");
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("X-StudyPod-TTS-Provider", provider);
      res.setHeader("X-StudyPod-Literary-Style", style);
      res.sendFile(cachePath);
    } catch (err) {
      logger.error("Chapter generation failed:", err);
      res.status(500).json({ error: "Chapter generation failed" });
    }
  },
);

router.post(
  "/preview",
  requireAudiobookWrite,
  requireRuntime,
  async (req, res) => {
    try {
      const ownerId = requestUserId(req);
      const fileName = sanitizeFileName(req.body.fileName || "");
      const chapterId = String(req.body.chapterId || "").trim();
      if (!fileName || !chapterId)
        return res
          .status(400)
          .json({ error: "fileName and chapterId are required" });
      const manifest = loadBookManifest(MANIFEST_DIR, fileName);
      if (isForeignManifest(manifest, ownerId))
        return res.status(404).json({ error: "Book not found" });

      const requestedVoice = req.body.voice || "immersive_narrator";
      const requestedStyle = req.body.style || DEFAULT_NARRATION_STYLE;
      const provider = normalizeTtsProvider(
        req.body.provider || process.env.AUDIOBOOK_TTS_PROVIDER || "kokoro",
        requestedVoice,
      );
      await assertProviderAvailable(provider);
      const chapter = await getChapterText(fileName, chapterId, ownerId);
      if (!chapter.text || chapter.text.length < 2)
        return res
          .status(400)
          .json({ error: "Chapter has no extractable text" });

      const analysis = chapter.manifest?.narrationDirection || null;
      const style = resolveLiteraryPreset(requestedStyle, analysis);
      const voice = resolveVoiceForProvider(requestedVoice, provider, style, 0);
      const pronunciations = resolvePronunciationEntries(
        chapter.text,
        req.body.pronunciations,
      );
      const narrationSignature = createNarrationSignature({
        requestedPreset: requestedStyle,
        analysis,
        pronunciations,
        voice,
        provider,
      });
      const sampleText = narrationPreview(humanizeNarrationText(chapter.text));
      const cacheKey = previewCacheKey(ownerId, {
        fileName, sampleText, style,
        pipelineVersion: AUDIOBOOK_PIPELINE_VERSION,
        chapterId,
        voice,
        provider,
        narrationSignature,
        contentHash: chapter.chapter?.contentHash,
      });
      const cachePath = path.join(AUDIO_CACHE_DIR, cacheKey);

      const reused = isUsableAudioFile(cachePath);
      if (!reused) {
        const generated = await runPreview(ownerId, async () => {
          const engine = provider === "kokoro" ? await getTTS() : null;
          await generateChunkedAudio({
            engine,
            text: sampleText,
            voice,
            cachePath,
            provider,
            style,
            analysis,
            pronunciations,
          });
        });
        if (!generated) return res.status(429).json({ error: "Sample already in progress" });
        if (!isUsableAudioFile(cachePath)) return res.status(503).json({ error: "Sample unavailable" });
      }

      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-StudyPod-Preview", reused ? "cached" : "fresh");
      res.setHeader("Content-Type", "audio/wav");
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("X-StudyPod-TTS-Provider", provider);
      res.setHeader("X-StudyPod-Literary-Style", style);
      res.sendFile(cachePath);
    } catch (err) {
      logger.error("Audiobook preview failed:", err);
      res.status(500).json({ error: "Audiobook preview failed" });
    }
  },
);

// ─── GENERATE FULL AUDIOBOOK ─────────────────────────────────────────────────

export const runFullAudiobookJob = async ({
  jobId,
  renderId,
  fileName,
  chapterIds,
  requestedVoice,
  normalizedProvider,
  requestedStyle,
  style,
  analysis,
  pronunciations: _pronunciations,
  userPronunciations = [],
  narrationSignature: _narrationSignature,
  contentSignature,
  outputFormat,
  includeFraming = false,
  ownerId,
}) => {
  let activeChapterId = null;
  try {
    const profile = getNarrationProfile(style);
    const engine = normalizedProvider === "kokoro" ? await getTTS() : null;
    const chapterTitles = [];
    const chapterPaths = [];
    const chapterDurations = [];
    const safeName = safeCachePart(fileName);
    let cachedChapters = 0;
    let availableChapterCount = 0;

    await mutateOwnedManifestForJob({
      fileName,
      ownerId,
      jobId,
      renderId,
      mutate: (current) =>
        patchAudiobookRender(current, renderId, {
          status: "processing",
          activeJobId: jobId,
          activeChapterId: null,
          startedAt:
            current.renders?.[renderId]?.startedAt || new Date().toISOString(),
          failedAt: null,
          error: null,
        }),
    });

    for (let i = 0; i < chapterIds.length; i += 1) {
      // Bounded cancellation point: check between chapters so an owner
      // cancel stops the job without killing the process.
      throwIfJobCancelled(jobId);
      const cid = chapterIds[i];
      activeChapterId = cid;
      const voice = resolveVoiceForProvider(
        requestedVoice,
        normalizedProvider,
        style,
        i,
      );
      const chapter = await getChapterText(fileName, cid, ownerId);
      const chapterPronunciations = resolvePronunciationEntries(
        chapter.text,
        userPronunciations,
      );
      const chapterNarrationSignature = createNarrationSignature({
        requestedPreset: requestedStyle,
        analysis,
        pronunciations: chapterPronunciations,
        voice,
        provider: normalizedProvider,
        includeFraming: includeFraming && (i === 0 || i === chapterIds.length - 1),
      });
      const cacheKey = chapterCacheKeyFor({
        fileName,
        pipelineVersion: AUDIOBOOK_PIPELINE_VERSION,
        chapterId: cid,
        voice,
        provider: normalizedProvider,
        narrationSignature: chapterNarrationSignature,
        contentHash: chapter.chapter?.contentHash,
      });
      const cachePath = path.join(AUDIO_CACHE_DIR, cacheKey);
      const hasCachedChapter = isUsableAudioFile(cachePath);

      await mutateOwnedManifestForJob({
        fileName,
        ownerId,
        jobId,
      renderId,
        mutate: (current) => {
          let next = patchAudiobookRender(current, renderId, {
            status: "processing",
            activeJobId: jobId,
            activeChapterId: cid,
            error: null,
          });
          const attempts =
            next.renders?.[renderId]?.chapters?.[cid]?.attempts || 0;
          next = patchAudiobookRenderChapter(next, renderId, cid, {
            status: "processing",
            attempts: attempts + (hasCachedChapter ? 0 : 1),
            voice,
            startedAt: new Date().toISOString(),
            error: null,
          });
          return next;
        },
      });

      persistJob(jobId, {
        ...readJob(jobId),
        status: "processing",
        phase: hasCachedChapter ? "using-cache" : "narrating",
        activeChapterId: cid,
        activeChapterTitle: chapter.title,
        activeVoice: voice,
        activeSegmentKind: null,
        progress: Math.round((i / chapterIds.length) * 94),
        completedChapters: availableChapterCount,
        availableChapterCount,
        cachedChapters,
        playbackManifestUrl: playbackManifestUrlFor(fileName, renderId),
      });

      if (!hasCachedChapter) {
        if (!chapter.text || chapter.text.trim().length < 2) {
          throw new Error(`Selected chapter has no narration text: ${cid}`);
        }

        logger.info(
          `  🔊 Full book: directing ${i + 1}/${chapterIds.length} (${chapter.title}) as ${style}`,
        );
        try {
          await generateChunkedAudio({
            engine,
            text: chapter.text,
            voice,
            cachePath,
            provider: normalizedProvider,
            style,
            analysis,
            pronunciations: chapterPronunciations,
            framingText: includeFraming && i === 0
              ? "This recording presents the selected text."
              : "",
            outroText: includeFraming && i === chapterIds.length - 1
              ? "End of the selected text."
              : "",
            cancelJobId: jobId,
            onProgress: async ({
              completedChunks,
              totalChunks,
              cachedChunks: cachedAudioChunks,
              activeSegmentKind,
            }) => {
              // Fence late progress: never publish progress over a cancellation.
              throwIfJobCancelled(jobId);
              const chapterFraction =
                totalChunks > 0 ? completedChunks / totalChunks : 0;
              persistJob(jobId, {
                ...readJob(jobId),
                status: "processing",
                phase: "narrating",
                progress: Math.min(
                  94,
                  Math.round(((i + chapterFraction) / chapterIds.length) * 94),
                ),
                completedChapters: availableChapterCount,
                availableChapterCount,
                cachedChapters,
                activeChunk: completedChunks,
                activeChunkCount: totalChunks,
                cachedAudioChunks,
                activeSegmentKind,
              });
            },
          });
        } catch (error) {
          await mutateOwnedManifestForJob({
            fileName,
            ownerId,
            jobId,
      renderId,
            mutate: (current) =>
              patchAudiobookRenderChapter(current, renderId, cid, {
                status: "failed",
                error: String(error?.message || "Chapter narration failed"),
              }),
          });
          throw error;
        }
      } else {
        cachedChapters += 1;
      }

      if (!isUsableAudioFile(cachePath)) {
        throw new Error(`Chapter audio was not created: ${cid}`);
      }
      const fileSizeBytes = fs.statSync(cachePath).size;
      const durationSeconds = await probeAudioDurationSeconds(cachePath);
      if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
        throw new Error(`Chapter audio has no valid duration: ${cid}`);
      }
      const position = chapter.manifest.chapters.findIndex((entry) => entry.id === cid);
      if (position < 0) throw new Error("Missing section in book manifest");
      chapterTitles.push({ number: position + 1, title: chapter.title });
      chapterPaths.push(cachePath);
      chapterDurations.push(durationSeconds);
      availableChapterCount += 1;

      await mutateOwnedManifestForJob({
        fileName,
        ownerId,
        jobId,
      renderId,
        mutate: (current) =>
          patchAudiobookRenderChapter(current, renderId, cid, {
            status: "completed",
            voice,
            audioFileName: cacheKey,
            audioFormat: "wav",
            fileSizeBytes,
            durationSeconds,
            completedAt: new Date().toISOString(),
            error: null,
          }),
      });

      persistJob(jobId, {
        ...readJob(jobId),
        status: "processing",
        phase: "narrating",
        progress: Math.round(((i + 1) / chapterIds.length) * 94),
        completedChapters: availableChapterCount,
        availableChapterCount,
        cachedChapters,
        activeChunk: null,
        activeChunkCount: null,
        activeSegmentKind: null,
        playbackManifestUrl: playbackManifestUrlFor(fileName, renderId),
      });
    }

    if (chapterPaths.length === 0 || chapterPaths.length !== chapterIds.length) {
      throw new Error("Full narration did not produce every selected chapter");
    }

    // Bounded cancellation point before the long ffmpeg encode.
    throwIfJobCancelled(jobId);

    const finalFileName = `${safeName}_${AUDIOBOOK_PIPELINE_VERSION}_${AUDIOBOOK_EXPORT_VERSION}_full_${safeCachePart(renderId)}.${outputFormat}`;
    const finalPath = path.join(AUDIO_CACHE_DIR, finalFileName);
    const finalAlreadyExists = isUsableAudioFile(finalPath) &&
      hasCompleteChapterDuration(await probeAudioDurationSeconds(finalPath), chapterDurations);

    await mutateOwnedManifestForJob({
      fileName,
      ownerId,
      jobId,
      renderId,
      mutate: (current) =>
        patchAudiobookRender(current, renderId, {
          status: "processing",
          activeJobId: jobId,
          activeChapterId: null,
          final: {
            status: finalAlreadyExists ? "completed" : "processing",
            fileName: finalFileName,
            format: outputFormat,
            fileSizeBytes: finalAlreadyExists ? fs.statSync(finalPath).size : 0,
            completedAt: finalAlreadyExists ? new Date().toISOString() : null,
            error: null,
          },
        }),
    });

    persistJob(jobId, {
      ...readJob(jobId),
      status: "processing",
      phase: finalAlreadyExists ? "using-cache" : "encoding",
      progress: 96,
      activeChapterId: null,
      activeChapterTitle: null,
      activeChunk: null,
      activeChunkCount: null,
      activeSegmentKind: null,
      availableChapterCount,
      playbackManifestUrl: playbackManifestUrlFor(fileName, renderId),
    });

    if (!finalAlreadyExists) {
      logger.info(
        `  📎 Encoding ${chapterPaths.length} chapter files as ${outputFormat}...`,
      );
      await encodeFullAudiobook({
        chapterTitles,
        chapterPaths,
        outputPath: finalPath,
        format: outputFormat,
        chapterPauseMs: profile.chapterPauseMs || 1_000,
        cancelJobId: jobId,
      });
    }

    // Fence late completion: a cancel during encoding must win over export.
    throwIfJobCancelled(jobId);
    const fileSizeBytes = fs.statSync(finalPath).size;
    const durationSeconds = await probeAudioDurationSeconds(finalPath);
    if (!hasCompleteChapterDuration(durationSeconds, chapterDurations)) {
      throw new Error("Exported audio is incomplete or has an invalid duration");
    }
    // Final fence immediately before publishing completion.
    throwIfJobCancelled(jobId);
    const completedAt = new Date().toISOString();
    await mutateOwnedManifestForJob({
      fileName,
      ownerId,
      jobId,
      renderId,
      checkOwnership: true,
      mutate: (current) =>
        patchAudiobookRender(current, renderId, {
          status: "completed",
          activeJobId: jobId,
          activeChapterId: null,
          completedAt,
          failedAt: null,
          error: null,
          final: {
            status: "completed",
            fileName: finalFileName,
            format: outputFormat,
            fileSizeBytes,
            durationSeconds,
            completedAt,
            error: null,
          },
        }),
    });

    logger.info(`  ✅ Full audiobook saved: ${finalFileName}`);
    return persistJob(jobId, {
      ...readJob(jobId),
      status: "completed",
      phase: "completed",
      progress: 100,
      renderId,
      contentSignature,
      requestedStyle,
      style,
      url: finalAudioUrlFor({ fileName, renderId }),
      legacyDownloadUrl: `/api/audiobook/download/${jobId}/${finalFileName}`,
      playbackManifestUrl: playbackManifestUrlFor(fileName, renderId),
      fileName: finalFileName,
      fileSizeBytes,
      durationSeconds,
      chapterCount: chapterPaths.length,
      completedChapters: chapterPaths.length,
      availableChapterCount,
      completedAt,
    });
  } catch (err) {
    const cancelled =
      err?.code === "AUDIOBOOK_JOB_CANCELLED" ||
      readAudiobookCancelMarker(jobId).present ||
      readJobStatus(jobId) === AUDIOBOOK_JOB_CANCELLED;
    if (cancelled) {
      return persistWorkerCancellation({ fileName, ownerId, renderId, jobId });
    }
    logger.error("Full generation failed:", err);
    try {
      await mutateOwnedManifestForJob({
        fileName,
        ownerId,
        jobId,
      renderId,
        mutate: (current) => {
          let next = current;
          if (
            activeChapterId &&
            next.renders?.[renderId]?.chapters?.[activeChapterId]?.status ===
              "processing"
          ) {
            next = patchAudiobookRenderChapter(
              next,
              renderId,
              activeChapterId,
              {
                status: "failed",
                error: String(err?.message || "Chapter narration failed"),
              },
            );
          }
          return patchAudiobookRender(next, renderId, {
            status: "paused",
            activeJobId: jobId,
            activeChapterId: null,
            failedAt: new Date().toISOString(),
            error: String(err?.message || "Audiobook generation failed"),
          });
        },
      });
    } catch (manifestError) {
      if (manifestError?.code === "AUDIOBOOK_JOB_CANCELLED") {
        return persistWorkerCancellation({ fileName, ownerId, renderId, jobId });
      }
      logger.error("Could not persist paused audiobook render:", manifestError);
    }
    persistJob(jobId, {
      ...readJob(jobId),
      status: "failed",
      phase: "failed",
      renderId,
      playbackManifestUrl: playbackManifestUrlFor(fileName, renderId),
      error: "Audiobook generation failed",
      failedAt: new Date().toISOString(),
    });
    throw err;
  }
};

const pauseRenderAfterWorkerFailure = async (payload, errorMessage) => {
  if (!payload?.fileName || !payload?.renderId) return;
  if (
    payload?.jobId &&
    readAudiobookCancelMarker(payload.jobId).present
  ) {
    logger.info(
      `Not pausing cancelled audiobook render for job ${payload.jobId}`,
    );
    return;
  }
  try {
    await mutateOwnedManifest({
      fileName: payload.fileName,
      ownerId: payload.ownerId,
      mutate: (current) =>
        patchAudiobookRender(current, payload.renderId, {
          status: "paused",
          activeJobId: payload.jobId,
          activeChapterId: null,
          failedAt: new Date().toISOString(),
          error: errorMessage,
        }),
    });
  } catch (error) {
    logger.error("Could not pause crashed audiobook render:", error);
  }
};

const launchFullAudiobookWorker = (payload) => {
  const worker = new Worker(
    new URL("../workers/audiobookGenerationWorker.js", import.meta.url),
    {
      workerData: payload,
    },
  );
  // Cooperative cancellation only: the worker is never terminated from here
  // (it may hold the manifest lock or own an ffmpeg child). It observes the
  // tombstone at bounded checkpoints and reports back; active tracking is
  // released only on its terminal receipt or exit.
  activeWorkerJobs.add(payload.jobId);

  worker.on("message", (message) => {
    if (message?.status === "completed") {
      activeWorkerJobs.delete(payload.jobId);
      audiobookRenderAdmission.release(payload.jobId);
      const current = readJob(payload.jobId);
      if (isCancelledAudiobookJob(current)) {
        logger.info(
          `Audiobook worker late completion for cancelled job ${payload.jobId} ignored`,
        );
        return;
      }
      logger.info(`  ✅ Audiobook worker completed job ${payload.jobId}`);
    } else if (message?.status === "cancelled") {
      activeWorkerJobs.delete(payload.jobId);
      audiobookRenderAdmission.release(payload.jobId);
      logger.info(`Audiobook worker acknowledged cancellation ${payload.jobId}`);
      return;
    } else if (message?.status === "failed") {
      activeWorkerJobs.delete(payload.jobId);
      audiobookRenderAdmission.release(payload.jobId);
      const current = readJob(payload.jobId);
      if (isCancelledAudiobookJob(current)) {
        logger.info(
          `Audiobook worker late failure for cancelled job ${payload.jobId} ignored`,
        );
        return;
      }
      logger.error(
        `Audiobook worker reported failure for ${payload.jobId}: ${message.error || "unknown error"}`,
      );
    }
  });
  worker.on("error", (error) => {
    const current = readJob(payload.jobId);
    if (isCancelledAudiobookJob(current)) {
      logger.info(
        `Audiobook worker error after cancellation ${payload.jobId} ignored`,
      );
      return;
    }
    logger.error(`Audiobook worker error for ${payload.jobId}:`, error);
    void pauseRenderAfterWorkerFailure(
      payload,
      String(error?.message || "Audiobook rendering worker failed"),
    );
    if (current?.status === "processing") {
      persistJob(payload.jobId, {
        ...current,
        status: "failed",
        phase: "failed",
        error: "Audiobook rendering worker failed.",
        failedAt: new Date().toISOString(),
      });
    }
  });
  worker.on("exit", (code) => {
    activeWorkerJobs.delete(payload.jobId);
    audiobookRenderAdmission.release(payload.jobId);
    if (code === 0) return;
    const current = readJob(payload.jobId);
    if (isCancelledAudiobookJob(current)) {
      logger.info(
        `Audiobook worker exit ${code} after cancellation ${payload.jobId} ignored`,
      );
      return;
    }
    void pauseRenderAfterWorkerFailure(
      payload,
      `Audiobook worker exited with code ${code}`,
    );
    if (current?.status === "processing") {
      persistJob(payload.jobId, {
        ...current,
        status: "failed",
        phase: "failed",
        error: `Audiobook worker exited with code ${code}`,
        failedAt: new Date().toISOString(),
      });
    }
  });
  worker.unref();
  return worker;
};

router.post(
  "/generate-full",
  requireAudiobookWrite,
  requireRuntime,
  audiobookAudioMutationAdmission,
  async (req, res) => {
    let reservedGenerationJobId = null;
    let workerOwnsReservation = false;
    try {
      const ownerId = requestUserId(req);
      const {
        fileName: rawFileName,
        voice: requestedVoice = "immersive_narrator",
        provider = process.env.AUDIOBOOK_TTS_PROVIDER || "kokoro",
        style: requestedStyle = DEFAULT_NARRATION_STYLE,
        pronunciations: requestedPronunciations = [],
        outputFormat: requestedOutputFormat = "mp3",
        includeFraming = false,
      } = req.body;
      let { chapterIds } = req.body;

      if (!rawFileName)
        return res.status(400).json({ error: "fileName is required" });
      const fileName = sanitizeFileName(rawFileName);
      const outputFormat = ["mp3", "m4b", "wav"].includes(requestedOutputFormat)
        ? requestedOutputFormat
        : "mp3";
      let manifest = loadBookManifest(MANIFEST_DIR, fileName);
      if (!isOwnedAudiobookManifest(manifest, ownerId)) {
        return res.status(404).json({ error: "Book not found. Import it through Audiobook Studio to establish ownership." });
      }
      try {
        chapterIds = selectNarrationChapterIds(manifest, chapterIds);
      } catch (error) {
        return res.status(400).json({ error: error.message });
      }

      const analysis =
        manifest?.narrationDirection ||
        analyzeLiteraryDirection({
          title: manifest?.title,
          author: manifest?.author,
          description: manifest?.description,
          text:
            manifest?.chapters
              ?.map((chapter) => chapter.narrationText || chapter.text || "")
              .join("\n\n") || "",
        });
      const style = resolveLiteraryPreset(requestedStyle, analysis);
      const profile = getNarrationProfile(style);
      const normalizedProvider = normalizeTtsProvider(provider, requestedVoice);
      await assertProviderAvailable(normalizedProvider);
      const selectedNarrationText = manifest.chapters
        .filter((chapter) => chapterIds.includes(String(chapter.id)))
        .map((chapter) => chapter.narrationText || chapter.text || "")
        .join("\n\n");
      const userPronunciations = Array.isArray(requestedPronunciations)
        ? requestedPronunciations
        : [];
      const pronunciations = resolvePronunciationEntries(
        selectedNarrationText,
        userPronunciations,
      );
      const resolvedVoice = resolveVoiceForProvider(
        requestedVoice,
        normalizedProvider,
        style,
        0,
      );
      const renderVoiceSignature =
        requestedVoice === "soothing_mix" && normalizedProvider === "kokoro"
          ? `${requestedVoice}:${(
              profile.chapterVoiceRotation || [resolvedVoice]
            ).join(",")}`
          : resolvedVoice;
      const narrationSignature = createNarrationSignature({
        requestedPreset: requestedStyle,
        analysis,
        pronunciations,
        voice: renderVoiceSignature,
        provider: normalizedProvider,
        includeFraming: includeFraming === true,
      });

      const contentSignature = createBookContentSignature(manifest, chapterIds);
      const renderId = createAudiobookRenderId({
        fileName,
        pipelineVersion: AUDIOBOOK_PIPELINE_VERSION,
        exportVersion: AUDIOBOOK_EXPORT_VERSION,
        chapterIds,
        provider: normalizedProvider,
        voice: renderVoiceSignature,
        style,
        narrationSignature,
        contentSignature,
        outputFormat,
      });
      const staleActiveJobId = manifest.renders?.[renderId]?.activeJobId;
      if (staleActiveJobId && await reconcileTerminalAudiobookActiveJob({
        fileName, ownerId, renderId, jobId: staleActiveJobId,
      })) {
        manifest = loadBookManifest(MANIFEST_DIR, fileName) || manifest;
      }
      const playbackManifestUrl = playbackManifestUrlFor(fileName, renderId);
      const estimatedWords =
        manifest.chapters
          .filter((chapter) => chapterIds.includes(chapter.id))
          .reduce(
            (sum, chapter) =>
              sum +
              String(chapter.narrationText || chapter.text || "")
                .split(/\s+/)
                .filter(Boolean).length,
            0,
          );
      const estimatedDurationMinutes = Math.max(
        1,
        Math.round(estimatedWords / (155 * profile.speed)),
      );

      const existingRender = manifest.renders?.[renderId] || null;
      const existingJobId = existingRender?.activeJobId || null;
      const existingJob = existingJobId ? readJob(existingJobId) : null;
      const finalFileName = existingRender?.final?.fileName;
      const finalReady = Boolean(
        existingRender?.status === "completed" &&
          existingRender?.final?.status === "completed" &&
          finalFileName && path.basename(finalFileName) === finalFileName &&
          isUsableAudioFile(path.join(AUDIO_CACHE_DIR, finalFileName)) &&
          chapterIds.every((id) => existingRender.chapters?.[id]?.status === "completed")
      ) && hasCompleteChapterDuration(
        await probeAudioDurationSeconds(path.join(AUDIO_CACHE_DIR, finalFileName)),
        chapterIds.map((id) => existingRender.chapters?.[id]?.durationSeconds),
      );

      if (finalReady) {
        const completedJobId = existingJobId || `full_${renderId}`;
        const completedJob = persistJob(completedJobId, {
          ...existingJob,
          ownerId,
          bookFileName: fileName,
          renderId,
          status: "completed",
          pipelineVersion: AUDIOBOOK_PIPELINE_VERSION,
          phase: "completed",
          progress: 100,
          chapterCount: chapterIds.length,
          completedChapters: chapterIds.length,
          availableChapterCount: chapterIds.length,
          cachedChapters: chapterIds.length,
          provider: normalizedProvider,
          voice: resolvedVoice,
          requestedStyle,
          style,
          narrationSignature,
          contentSignature,
          outputFormat,
          estimatedWords,
          estimatedDurationMinutes,
          playbackManifestUrl,
          url: finalAudioUrlFor({ fileName, renderId }),
          fileName: finalFileName,
          fileSizeBytes: existingRender.final.fileSizeBytes,
          durationSeconds: existingRender.final.durationSeconds,
          completedAt:
            existingRender.completedAt || existingRender.final.completedAt,
        });
        return res.json({
          jobId: completedJobId,
          renderId,
          status: completedJob.status,
          reused: true,
          resumed: false,
          playbackManifestUrl,
          url: completedJob.url,
          estimatedDurationMinutes,
          outputFormat,
          requestedStyle,
          style,
          literaryDirection: analysis,
          pronunciationCount: pronunciations.length,
        });
      }

      if (
        existingJobId &&
        existingJob?.status === "processing" &&
        activeWorkerJobs.has(existingJobId)
      ) {
        return res.json({
          jobId: existingJobId,
          renderId,
          status: "processing",
          reused: true,
          resumed: true,
          playbackManifestUrl,
          estimatedDurationMinutes,
          outputFormat,
          requestedStyle,
          style,
          literaryDirection: analysis,
          pronunciationCount: pronunciations.length,
        });
      }

      // Never let a retry share chapter-cache output paths with the previous
      // execution while it is still alive: the old worker observes the
      // tombstone at its next checkpoint and exits, then the retry may start
      // and safely reuse the valid completed chunk caches it leaves behind.
      const retryBlock = selectAudiobookRetryBlock({
        renderActiveJobId: existingRender?.activeJobId || null,
        isWorkerActive: activeWorkerJobs.has(existingRender?.activeJobId),
      });
      if (retryBlock) {
        return res.status(409).json({
          error:
            "The previous audiobook execution is still stopping. Wait for it to finish cancelling, then retry; completed chapters remain reusable.",
          code: retryBlock,
          renderId,
          previousJobId: existingRender?.activeJobId || null,
        });
      }

      const jobId = `full_${randomUUID()}`;
      if (!audiobookRenderAdmission.tryAcquire(jobId)) {
        return res.status(429).json({
          error: "Audiobook generation is busy. Wait for the current render to finish, then retry.",
          code: "AUDIOBOOK_GENERATION_BUSY",
        });
      }
      reservedGenerationJobId = jobId;
      manifest = await mutateOwnedManifest({
        fileName,
        ownerId,
        mutate: (current) =>
          initializeAudiobookRender(current, {
            renderId,
            forceStatus: true,
            status: "pending",
            pipelineVersion: AUDIOBOOK_PIPELINE_VERSION,
            provider: normalizedProvider,
            requestedVoice,
            voice: resolvedVoice,
            requestedStyle,
            style,
            narrationSignature,
            contentSignature,
            outputFormat,
            includeFraming: includeFraming === true,
            chapterIds,
            activeJobId: jobId,
            activeChapterId: null,
            error: null,
            failedAt: null,
          }).manifest,
      });

      const initialPlayback = createPublicPlaybackManifest(manifest, renderId);
      persistJob(jobId, {
        ownerId,
        bookFileName: fileName,
        renderId,
        status: "processing",
        pipelineVersion: AUDIOBOOK_PIPELINE_VERSION,
        phase: "preparing",
        progress: 0,
        chapterCount: chapterIds.length,
        completedChapters: initialPlayback.availableChapterCount,
        availableChapterCount: initialPlayback.availableChapterCount,
        cachedChapters: initialPlayback.availableChapterCount,
        provider: normalizedProvider,
        voice: resolvedVoice,
        requestedStyle,
        style,
        literaryDirection: analysis,
        pronunciationCount: pronunciations.length,
        narrationSignature,
        contentSignature,
        outputFormat,
        includeFraming: includeFraming === true,
        estimatedWords,
        estimatedDurationMinutes,
        playbackManifestUrl,
        resumed: Boolean(existingRender),
        startedAt: new Date().toISOString(),
      });

      const workerPayload = {
        ownerId,
        jobId,
        renderId,
        fileName,
        chapterIds,
        requestedVoice,
        normalizedProvider,
        requestedStyle,
        style,
        analysis,
        pronunciations,
        userPronunciations,
        narrationSignature,
        contentSignature,
        outputFormat,
        includeFraming: includeFraming === true,
      };

      launchFullAudiobookWorker(workerPayload);
      workerOwnsReservation = true;

      res.json({
        jobId,
        renderId,
        status: "processing",
        reused: false,
        resumed: Boolean(existingRender),
        playbackManifestUrl,
        availableChapterCount: initialPlayback.availableChapterCount,
        estimatedDurationMinutes,
        outputFormat,
        requestedStyle,
        style,
        literaryDirection: analysis,
        pronunciationCount: pronunciations.length,
      });
    } catch (err) {
      logger.error("Could not start audiobook generation:", err);
      res.status(500).json({ error: "Could not start audiobook generation" });
    } finally {
      if (reservedGenerationJobId && !workerOwnsReservation) {
        audiobookRenderAdmission.release(reservedGenerationJobId);
      }
      res.locals.releaseAudiobookAdmission?.();
    }
  },
);

// ─── JOB STATUS & DOWNLOAD ──────────────────────────────────────────────────

router.get("/job-status/:id", requireRuntime, (req, res) => {
  const ownerId = requestUserId(req);
  const jobId = req.params.id;
  const job = readJob(jobId);
  if (!job || job.ownerId !== ownerId) {
    return res.status(404).json({ error: "Job not found" });
  }

  const sourceBookFileName =
    job.bookFileName ||
    (job.status !== "completed" && job.fileName ? job.fileName : null);
  const manifest = sourceBookFileName
    ? loadBookManifest(MANIFEST_DIR, sourceBookFileName)
    : null;
  const render = job.renderId ? manifest?.renders?.[job.renderId] : null;
  const playback = manifest
    ? createPublicPlaybackManifest(manifest, job.renderId)
    : null;
  const workerIsActive = activeWorkerJobs.has(jobId);
  const staleProcessingJob =
    job.status === "processing" &&
    !workerIsActive &&
    render?.activeJobId === jobId &&
    render?.status === "processing";
  const { ownerId: _privateOwnerId, ...publicJob } = job;
  const isCancelled = publicJob.status === AUDIOBOOK_JOB_CANCELLED;
  if (isCancelled) {
    // Never expose a full-download URL for a cancelled job, even if a stale
    // worker write left one behind in the job JSON.
    delete publicJob.url;
    delete publicJob.legacyDownloadUrl;
  }
  res.setHeader("Cache-Control", "no-store");
  res.json({
    ...publicJob,
    status: staleProcessingJob ? "paused" : publicJob.status,
    phase: staleProcessingJob ? "paused" : publicJob.phase,
    cancelling: isCancelled && workerIsActive,
    workerActive: workerIsActive,
    renderStatus: staleProcessingJob ? "paused" : render?.status,
    availableChapterCount:
      playback?.availableChapterCount ?? publicJob.availableChapterCount ?? 0,
    canPlay: playback?.canPlay || false,
    playbackManifestUrl:
      publicJob.playbackManifestUrl ||
      (sourceBookFileName && job.renderId
        ? playbackManifestUrlFor(sourceBookFileName, job.renderId)
        : null),
  });
});

router.post(
  '/job-status/:id/cancel', requireAudiobookWrite, requireRuntime,
  async (req, res) => {
    const ownerId = requestUserId(req);
    const jobId = String(req.params.id || '');
    const job = readJob(jobId);
    if (!job || job.ownerId !== ownerId) return res.status(404).json({ error: 'Job not found' });
    const respond = (value, extra = {}) => {
      const { ownerId: _owner, url: _url, legacyDownloadUrl: _legacy, ...publicJob } = value;
      const workerActive = activeWorkerJobs.has(jobId);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ ...publicJob, cancelled: true, cancelling: workerActive, workerActive, ...extra });
    };
    if (job.status === AUDIOBOOK_JOB_CANCELLED) return respond(job, { alreadyCancelled: true });
    if (job.status === 'completed') return res.status(409).json({ error: 'Job is already completed', code: 'AUDIOBOOK_JOB_ALREADY_COMPLETED', status: 'completed' });
    const fileName = job.bookFileName;
    const renderId = job.renderId;
    if (!fileName || !renderId) return res.status(409).json({ error: 'Job context is missing; cancellation cannot be safely serialized', code: 'AUDIOBOOK_JOB_CONTEXT_MISSING' });
    let marker;
    try {
      await mutateOwnedManifest({ fileName, ownerId, mutate: (current) => {
        const render = current.renders?.[renderId];
        if (current.ownerId !== ownerId || !render) {
          throw Object.assign(new Error('Job context is unavailable'), { code: 'AUDIOBOOK_JOB_CONTEXT_MISSING' });
        }
        if (render.status === 'completed') {
          throw Object.assign(new Error('Job completed before cancellation'), { code: 'AUDIOBOOK_JOB_ALREADY_COMPLETED' });
        }
        if (render.activeJobId && render.activeJobId !== jobId) {
          throw createRenderSupersededError(jobId, render.activeJobId);
        }
        // Cancellation and final publication linearize under the SAME lock.
        // A losing cancel never creates a marker or rolls back completed work.
        const written = writeAudiobookCancelMarker(jobId, ownerId, { renderId, bookFileName: fileName });
        if (!written.ok) throw Object.assign(new Error('Cancellation could not be recorded'), { code: 'AUDIOBOOK_CANCEL_NOT_DURABLE', cause: written.error });
        marker = written.marker;
        return cancelAudiobookRender(current, renderId, { jobId, reason: 'Cancelled by owner' });
      } });
    } catch (error) {
      if (!marker) {
        const conflict = ['AUDIOBOOK_JOB_ALREADY_COMPLETED', 'AUDIOBOOK_RENDER_SUPERSEDED', 'AUDIOBOOK_JOB_CONTEXT_MISSING'].includes(error?.code);
        logger.warn(`Audiobook cancel rejected for ${jobId}: ${error?.code || 'storage failure'}`);
        return res.status(conflict ? 409 : 503).json({ error: conflict ? error.message : 'Cancellation was not recorded; retry the request', code: error?.code || 'AUDIOBOOK_CANCEL_NOT_DURABLE' });
      }
      // The authoritative marker is already durable. A failed manifest mirror
      // does not undo cancellation or justify claiming that no cancel happened.
      logger.error('Cancellation recorded, but its manifest mirror needs recovery', error);
    }
    const cancelled = persistJob(jobId, { ...job, status: AUDIOBOOK_JOB_CANCELLED,
      phase: AUDIOBOOK_JOB_CANCELLED, activeChapterId: null, activeChunk: null,
      error: null, url: undefined, legacyDownloadUrl: undefined, cancelledAt: marker.cancelledAt });
    return respond(cancelled);
  },
);

router.get("/download/:jobId/:filename", requireRuntime, (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  const ownerId = requestUserId(req);
  const job = readJob(req.params.jobId);
  const fileName = path.basename(req.params.filename);
  if (
    !job ||
    job.ownerId !== ownerId ||
    job.status !== "completed" ||
    job.fileName !== fileName
  ) {
    return res.status(404).json({ error: "File not found" });
  }
  const filePath = path.join(AUDIO_CACHE_DIR, fileName);
  if (!fs.existsSync(filePath))
    return res.status(404).json({ error: "File not found" });
  res.download(filePath);
});

// ─── GUTENBERG IMPORT ────────────────────────────────────────────────────────

/**
 * POST /api/audiobook/import-gutenberg
 * Download an EPUB from Project Gutenberg by book ID, extract metadata + chapters.
 * Body: { bookId: number }
 * Example: { bookId: 1342 } → Pride and Prejudice
 */
router.post(
  "/import-gutenberg",
  requireAudiobookWrite,
  requireRuntime,
  async (req, res) => {
    try {
      const ownerId = requestUserId(req);
      const { bookId } = req.body;
      const normalizedBookId = String(bookId ?? "").trim();
      if (!/^\d+$/.test(normalizedBookId)) {
        return res.status(400).json({
          error:
            "A numeric Project Gutenberg bookId is required (e.g. 1342 for Pride and Prejudice)",
        });
      }

      const ownerPrefix = safeCachePart(ownerId).slice(0, 16);
      const safeFileName = `${ownerPrefix}_pg${normalizedBookId}.epub`;
      const permanentPath = path.join(UPLOADS_DIR, safeFileName);

      if (!fs.existsSync(permanentPath)) {
        const urls = [
          `https://www.gutenberg.org/ebooks/${normalizedBookId}.epub.noimages`,
          `https://www.gutenberg.org/ebooks/${normalizedBookId}.epub.images`,
          `https://www.gutenberg.org/cache/epub/${normalizedBookId}/pg${normalizedBookId}.epub`,
        ];

        let downloaded = false;
        for (const url of urls) {
          try {
            logger.info(`📥 Trying: ${url}`);
            const response = await fetch(url, {
              redirect: "follow",
              headers: { "User-Agent": "StudyPodLM/1.0 (Audiobook Studio)" },
              signal: AbortSignal.timeout(30_000),
            });

            if (response.ok) {
              const contentLength = Number(
                response.headers.get("content-length") || 0,
              );
              if (contentLength > MAX_BOOK_UPLOAD_BYTES) {
                logger.warn(
                  `  ⚠️ Gutenberg EPUB exceeds the ${MAX_BOOK_UPLOAD_BYTES}-byte limit`,
                );
                continue;
              }
              const buf = Buffer.from(await response.arrayBuffer());
              if (buf.length > MAX_BOOK_UPLOAD_BYTES) continue;
              if (buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b) {
                fs.writeFileSync(permanentPath, buf);
                logger.info(
                  `  ✅ Downloaded ${buf.length} bytes → ${safeFileName}`,
                );
                downloaded = true;
                break;
              }
              logger.warn(`  ⚠️ Response from ${url} is not a valid ZIP/EPUB`);
            } else {
              logger.warn(`  ⚠️ ${url} returned ${response.status}`);
            }
          } catch (fetchErr) {
            logger.warn(`  ⚠️ Fetch failed for ${url}: ${fetchErr.message}`);
          }
        }

        if (!downloaded) {
          return res.status(404).json({
            error: `Could not download EPUB for Gutenberg book #${normalizedBookId}. Check the ID at https://www.gutenberg.org/ebooks/${normalizedBookId}`,
          });
        }
      } else {
        logger.info(`📚 Using cached EPUB: ${safeFileName}`);
      }

      const book = await extractAndPersistBook({
        permanentPath,
        fileName: safeFileName,
        source: "gutenberg",
        ownerId,
      });
      res.json({
        ...book,
        gutenbergId: normalizedBookId,
        gutenbergUrl: `https://www.gutenberg.org/ebooks/${normalizedBookId}`,
      });
    } catch (err) {
      logger.error("Gutenberg import failed:", err);
      res.status(500).json({ error: "Gutenberg import failed" });
    }
  },
);

export default router;
