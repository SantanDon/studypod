/**
 * Component Utility Functions and Constants
 *
 * This file contains constants and helper functions used in context providers
 * and components to satisfy Fast Refresh requirements.
 */

// Auth Helpers
export const safeGetItem = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch (e) {
    console.error(`Failed to read localStorage key "${key}":`, e);
    return null;
  }
};

export const safeParseJSON = <T>(data: string | null): T | null => {
  if (!data) return null;
  try {
    return JSON.parse(data) as T;
  } catch (e) {
    console.error("Failed to parse JSON:", e);
    return null;
  }
};

// Guest Mode Constants and Helpers
export const GUEST_LIMITS = {
  notebooks: 3,
  sourcesPerNotebook: 5,
  messagesPerNotebook: 20,
  podcastsPerNotebook: 1,
  flashcardsPerNotebook: 10,
  quizzesPerNotebook: 2,
} as const;

export function generateGuestId(): string {
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error("Secure random generation is unavailable");
  }
  const bytes = new Uint8Array(18);
  globalThis.crypto.getRandomValues(bytes);
  const identifier = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `guest_${identifier}`;
}

export interface GuestUsage {
  notebooks: number;
  sources: number;
  messages: number;
  podcasts: number;
  flashcards: number;
  quizzes: number;
}

export function getInitialUsage(): GuestUsage {
  return {
    notebooks: 0,
    sources: 0,
    messages: 0,
    podcasts: 0,
    flashcards: 0,
    quizzes: 0,
  };
}

// Stored browser data is untrusted. Missing legacy fields start at zero; malformed
// present fields fail closed at their allowance instead of producing NaN or credits.
export function normalizeGuestUsage(value: unknown): GuestUsage {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
  const limits: GuestUsage = {
    notebooks: GUEST_LIMITS.notebooks, sources: GUEST_LIMITS.sourcesPerNotebook,
    messages: GUEST_LIMITS.messagesPerNotebook, podcasts: GUEST_LIMITS.podcastsPerNotebook,
    flashcards: GUEST_LIMITS.flashcardsPerNotebook, quizzes: GUEST_LIMITS.quizzesPerNotebook,
  };
  const usage = getInitialUsage();
  for (const key of Object.keys(usage) as (keyof GuestUsage)[]) {
    const count = record[key];
    usage[key] = count === undefined ? 0
      : typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
        ? count : limits[key];
  }
  return usage;
}

export function safeSetItem(key: string, value: string): boolean {
  try { localStorage.setItem(key, value); return true; }
  catch (error) { console.error(`Failed to save localStorage key "${key}":`, error); return false; }
}
