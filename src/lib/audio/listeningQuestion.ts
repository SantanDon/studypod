import { withAudiobookReadingContext } from "@/lib/audio/readingContext";

export const AUDIO_LISTENING_QUESTION_EVENT = "studypod:audio-listening-question";

const STORAGE_PREFIX = "studypod:audio-listening-question:";

export type AudioListeningQuestionRequest = {
  notebookId: string;
  sourceId: string;
  sourceTitle: string;
  chapterId: string;
  chapterIndex: number;
  chapterTitle: string;
  pageStart?: number;
  pageEnd?: number;
  timeSeconds: number;
  durationSeconds?: number;
  question: string;
};

const cleanSeconds = (seconds: number) =>
  Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));

export const formatListeningTimestamp = (seconds: number) => {
  const totalSeconds = cleanSeconds(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const remainder = totalSeconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
};

const formatPageRange = (request: AudioListeningQuestionRequest) => {
  if (!request.pageStart) return null;
  if (request.pageEnd && request.pageEnd !== request.pageStart) {
    return `pages ${request.pageStart}–${request.pageEnd}`;
  }
  return `page ${request.pageStart}`;
};

const safePromptLabel = (value: string) =>
  value.replace(/[\r\n[\]<>]/g, " ").replace(/\s+/g, " ").trim();

export const buildAudioListeningQuestionMessage = (
  request: AudioListeningQuestionRequest,
) => {
  const pageRange = formatPageRange(request);
  const location = [
    `chapter "${request.chapterTitle}"`,
    `${formatListeningTimestamp(request.timeSeconds)} into the chapter`,
    pageRange,
  ]
    .filter(Boolean)
    .join(", ");

  const message = [
    request.question.trim(),
    [
      "[Audio listening context:",
      `Book: ${safePromptLabel(request.sourceTitle)}`,
      `Position: ${safePromptLabel(location)}`,
      "Answer from this source and cite the relevant passage. If sentence-level audio timing is not available yet, ground the answer to the chapter/page range instead of pretending the timestamp maps to an exact sentence.",
      "]",
    ].join("\n"),
  ].join("\n\n");

  return withAudiobookReadingContext(message, {
    sourceId: request.sourceId,
    bookTitle: request.sourceTitle,
    chapterTitle: request.chapterTitle,
    chapterIndex: request.chapterIndex,
    isPlaying: false,
  });
};

export type QueuedListeningQuestion = AudioListeningQuestionRequest & { listener: string };

const storageKey = (notebookId: string, listener: string) =>
  STORAGE_PREFIX + JSON.stringify([listener, notebookId]);

export const queueAudioListeningQuestion = (
  request: QueuedListeningQuestion,
) => {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      storageKey(request.notebookId, request.listener),
      JSON.stringify(request),
    );
  } catch {
    // The event still provides a best-effort path when session storage is unavailable.
  }
  window.dispatchEvent(
    new CustomEvent<QueuedListeningQuestion>(AUDIO_LISTENING_QUESTION_EVENT, {
      detail: request,
    }),
  );
};

export const consumeQueuedAudioListeningQuestion = (
  notebookId: string | undefined,
  listener: string | null,
): QueuedListeningQuestion | null => {
  if (!listener || !notebookId || typeof window === "undefined") return null;
  const key = storageKey(notebookId, listener);
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(key);
    if (raw) window.sessionStorage.removeItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as QueuedListeningQuestion;
    if (
      !parsed ||
      parsed.listener !== listener ||
      parsed.notebookId !== notebookId ||
      !parsed.sourceId ||
      !parsed.chapterId ||
      !parsed.question?.trim()
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

export const clearQueuedAudioListeningQuestion = (notebookId: string, listener: string) => {
  if (!listener || !notebookId || typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(storageKey(notebookId, listener));
  } catch {
    // Best effort only.
  }
};
