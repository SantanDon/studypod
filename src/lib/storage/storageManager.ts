/**
 * Storage Manager - Handles localStorage size management, compression, and cleanup
 */

// Existing stored records use this prefix for legacy LZ payloads.
const COMPRESSION_PREFIX = "LZ:";

export interface StorageStats {
  totalBytes: number;
  totalMB: number;
  usedPercentage: number;
  maxBytes: number;
  maxMB: number;
  itemCount: number;
  breakdown: Record<string, { bytes: number; percentage: number }>;
  isNearLimit: boolean;
  availableBytes: number;
}

export interface StorageCleanupResult {
  success: boolean;
  freedBytes: number;
  itemsRemoved: number;
  errors: string[];
}

// Constants
export const STORAGE_CONSTANTS = {
  MAX_STORAGE_BYTES: 4 * 1024 * 1024, // 4MB (leave 1-6MB buffer from typical 5-10MB limit)
  WARNING_THRESHOLD: 0.8, // 80% usage triggers warning
  CRITICAL_THRESHOLD: 0.95, // 95% usage indicates critical storage pressure
  COMPRESSION_THRESHOLD: 1024, // Compress content larger than 1KB
  MANAGED_KEYS: [
    "notebooks",
    "sources",
    "notes",
    "chat_messages",
    "users",
    "passwords",
    "currentUser",
  ],
} as const;

/**
 * Calculate the byte size of a string (UTF-16 encoding in localStorage)
 */
export function getStringByteSize(str: string): number {
  return str.length * 2; // JavaScript strings are UTF-16, 2 bytes per character
}

/**
 * Get the total localStorage usage in bytes
 */
export function getStorageUsage(): number {
  let totalBytes = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key !== null) {
        const value = localStorage.getItem(key);
        if (value !== null) {
          totalBytes += getStringByteSize(key) + getStringByteSize(value);
        }
      }
    }
  } catch {
    console.error("Failed to calculate storage usage");
  }
  return totalBytes;
}

/**
 * Get detailed storage statistics
 */
export function getStorageStats(): StorageStats {
  const breakdown: Record<string, { bytes: number; percentage: number }> = Object.create(null);
  let totalBytes = 0;

  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key !== null) {
        const value = localStorage.getItem(key);
        if (value !== null) {
          const itemBytes = getStringByteSize(key) + getStringByteSize(value);
          breakdown[key] = { bytes: itemBytes, percentage: 0 };
          totalBytes += itemBytes;
        }
      }
    }

    // Calculate percentages
    for (const key in breakdown) {
      breakdown[key].percentage =
        totalBytes > 0 ? (breakdown[key].bytes / totalBytes) * 100 : 0;
    }
  } catch {
    console.error("Failed to get storage stats");
  }

  const usedPercentage = totalBytes / STORAGE_CONSTANTS.MAX_STORAGE_BYTES;

  return {
    totalBytes,
    totalMB: totalBytes / (1024 * 1024),
    usedPercentage,
    maxBytes: STORAGE_CONSTANTS.MAX_STORAGE_BYTES,
    maxMB: STORAGE_CONSTANTS.MAX_STORAGE_BYTES / (1024 * 1024),
    itemCount: Object.keys(breakdown).length,
    breakdown,
    isNearLimit: usedPercentage >= STORAGE_CONSTANTS.WARNING_THRESHOLD,
    availableBytes: Math.max(
      0,
      STORAGE_CONSTANTS.MAX_STORAGE_BYTES - totalBytes
    ),
  };
}

/**
 * Check if a given content size would exceed storage limits
 */
export function wouldExceedLimit(contentBytes: number): boolean {
  const currentUsage = getStorageUsage();
  return currentUsage + contentBytes > STORAGE_CONSTANTS.MAX_STORAGE_BYTES;
}

/**
 * Validate if content can be stored (returns error message or null if valid)
 */
export function validateStorageSize(
  key: string,
  content: string
): { valid: boolean; error?: string; suggestedAction?: string } {
  const contentBytes = getStringByteSize(content);
  const currentUsage = getStorageUsage();
  const existingItemSize = getItemSize(key);
  const keyBytes = getStringByteSize(key);
  const netIncrease = keyBytes + contentBytes - existingItemSize;

  // Users over the soft limit must still be able to shorten or remove work.
  if (netIncrease > 0 && currentUsage + netIncrease > STORAGE_CONSTANTS.MAX_STORAGE_BYTES) {
    const availableBytes = Math.max(
      0,
      existingItemSize - keyBytes + Math.max(0, STORAGE_CONSTANTS.MAX_STORAGE_BYTES - currentUsage)
    );
    return {
      valid: false,
      error: `Storage limit exceeded. Content size: ${formatBytes(contentBytes)}, Available: ${formatBytes(availableBytes)}`,
      suggestedAction:
        "Your saved data is unchanged. Try a smaller edit or export a backup before freeing space.",
    };
  }

  if (
    currentUsage + netIncrease >
    STORAGE_CONSTANTS.MAX_STORAGE_BYTES * STORAGE_CONSTANTS.WARNING_THRESHOLD
  ) {
    return {
      valid: true,
      error: `Warning: Storage is at ${((currentUsage + netIncrease) / STORAGE_CONSTANTS.MAX_STORAGE_BYTES * 100).toFixed(1)}% capacity`,
      suggestedAction: "Consider cleaning up unused data soon.",
    };
  }

  return { valid: true };
}

/**
 * Get size of a specific localStorage item
 */
export function getItemSize(key: string): number {
  try {
    const value = localStorage.getItem(key);
    if (value !== null) {
      return getStringByteSize(key) + getStringByteSize(value);
    }
  } catch {
    // Item doesn't exist
  }
  return 0;
}

/**
 * Format bytes to human-readable string
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 Bytes";
  const k = 1024;
  const sizes = ["Bytes", "KB", "MB", "GB"];
  const i = Math.max(0, Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k))));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

/**
 * Compress a string using LZ-style compression
 * Uses a simple but effective run-length + dictionary approach
 */
export function compressString(input: string): string {
  if (input.length < STORAGE_CONSTANTS.COMPRESSION_THRESHOLD) {
    return input; // Don't compress small content
  }

  try {
    const compressed = COMPRESSION_PREFIX + lzCompress(input);
    // Only persist an encoding the current reader can reproduce exactly.
    if (compressed.length < input.length * 0.9 && decompressString(compressed) === input) {
      return compressed;
    }
    return input;
  } catch {
    return input; // Return original on error
  }
}

/**
 * Decompress a string if it was compressed
 */
export function decompressString(input: string): string {
  if (!input.startsWith(COMPRESSION_PREFIX)) {
    return input;
  }

  try {
    return lzDecompress(input.slice(COMPRESSION_PREFIX.length));
  } catch {
    console.error("Failed to decompress string");
    return input; // Return as-is on error
  }
}

/**
 * Check if a string is compressed
 */
export function isCompressed(input: string): boolean {
  return input.startsWith(COMPRESSION_PREFIX);
}

/**
 * Simple LZ compression implementation
 */
function lzCompress(input: string): string {
  if (!input) return "";
  
  const dict: Record<string, number> = {};
  let dictSize = 256;
  const result: number[] = [];
  let w = "";

  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    const wc = w + c;
    
    if (dict[wc] !== undefined) {
      w = wc;
    } else {
      result.push(w.length === 1 ? w.charCodeAt(0) : dict[w]);
      dict[wc] = dictSize++;
      w = c;
    }
  }

  if (w) {
    result.push(w.length === 1 ? w.charCodeAt(0) : dict[w]);
  }

  // Convert to base64-safe string
  return btoa(result.map(n => String.fromCharCode(n % 65536)).join(""));
}

/**
 * Simple LZ decompression implementation
 */
function lzDecompress(compressed: string): string {
  if (!compressed) return "";

  try {
    const data = atob(compressed).split("").map(c => c.charCodeAt(0));
    
    const dict: string[] = [];
    for (let i = 0; i < 256; i++) {
      dict[i] = String.fromCharCode(i);
    }

    let w = dict[data[0]];
    let result = w;
    
    for (let i = 1; i < data.length; i++) {
      const k = data[i];
      let entry: string;
      
      if (dict[k] !== undefined) {
        entry = dict[k];
      } else if (k === dict.length) {
        entry = w + w[0];
      } else {
        throw new Error("Invalid compressed data");
      }

      result += entry;
      dict.push(w + entry[0]);
      w = entry;
    }

    return result;
  } catch (e) {
    throw new Error("Decompression failed: " + (e instanceof Error ? e.message : "Unknown error"));
  }
}

/**
 * Clean up old/unused data to free storage space
 */
export function cleanupOldData(options?: {
  maxAgeMs?: number;
  keepMinItems?: number;
  dryRun?: boolean;
}): StorageCleanupResult {
  const {
    maxAgeMs = 30 * 24 * 60 * 60 * 1000, // 30 days default
    keepMinItems = 5,
    dryRun = false,
  } = options || {};

  const result: StorageCleanupResult = {
    success: true,
    freedBytes: 0,
    itemsRemoved: 0,
    errors: [],
  };

  const now = Date.now();
  const cutoffDate = new Date(now - maxAgeMs).toISOString();

  try {
    // Clean up old chat messages
    const chatMessages = getAndParseItem<Array<{ id: string; created_at: string; notebook_id: string }>>("chat_messages");
    if (chatMessages.length > keepMinItems) {
      const sortedMessages = [...chatMessages].sort(
        (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      );
      
      const oldMessages = sortedMessages.filter(
        (m, i) => i >= keepMinItems && m.created_at < cutoffDate
      );

      if (oldMessages.length > 0) {
        const originalSize = getItemSize("chat_messages");
        const remainingMessages = chatMessages.filter(
          (m) => !oldMessages.some((om) => om.id === m.id)
        );

        if (!dryRun) {
          localStorage.setItem("chat_messages", JSON.stringify(remainingMessages));
        }

        const newSize = dryRun ? estimateJsonSize(remainingMessages) : getItemSize("chat_messages");
        result.freedBytes += originalSize - newSize;
        result.itemsRemoved += oldMessages.length;
      }
    }

    // Clean up orphaned sources (sources without notebooks)
    const notebooks = getAndParseItem<Array<{ id: string }>>("notebooks");
    const sources = getAndParseItem<Array<{ id: string; notebook_id: string }>>("sources");
    const notebookIds = new Set(notebooks.map((n) => n.id));
    const orphanedSources = sources.filter((s) => !notebookIds.has(s.notebook_id));

    if (orphanedSources.length > 0) {
      const originalSize = getItemSize("sources");
      const remainingSources = sources.filter(
        (s) => !orphanedSources.some((os) => os.id === s.id)
      );

      if (!dryRun) {
        localStorage.setItem("sources", JSON.stringify(remainingSources));
      }

      const newSize = dryRun ? estimateJsonSize(remainingSources) : getItemSize("sources");
      result.freedBytes += originalSize - newSize;
      result.itemsRemoved += orphanedSources.length;
    }

    // Clean up orphaned notes
    const notes = getAndParseItem<Array<{ id: string; notebook_id: string }>>("notes");
    const orphanedNotes = notes.filter((n) => !notebookIds.has(n.notebook_id));

    if (orphanedNotes.length > 0) {
      const originalSize = getItemSize("notes");
      const remainingNotes = notes.filter(
        (n) => !orphanedNotes.some((on) => on.id === n.id)
      );

      if (!dryRun) {
        localStorage.setItem("notes", JSON.stringify(remainingNotes));
      }

      const newSize = dryRun ? estimateJsonSize(remainingNotes) : getItemSize("notes");
      result.freedBytes += originalSize - newSize;
      result.itemsRemoved += orphanedNotes.length;
    }

    // Clean up orphaned chat messages
    const allChatMessages = getAndParseItem<Array<{ id: string; notebook_id: string }>>("chat_messages");
    const orphanedMessages = allChatMessages.filter((m) => !notebookIds.has(m.notebook_id));

    if (orphanedMessages.length > 0) {
      const originalSize = getItemSize("chat_messages");
      const remainingMessages = allChatMessages.filter(
        (m) => !orphanedMessages.some((om) => om.id === m.id)
      );

      if (!dryRun) {
        localStorage.setItem("chat_messages", JSON.stringify(remainingMessages));
      }

      const newSize = dryRun ? estimateJsonSize(remainingMessages) : getItemSize("chat_messages");
      result.freedBytes += originalSize - newSize;
      result.itemsRemoved += orphanedMessages.length;
    }

  } catch (error) {
    result.success = false;
    result.errors.push(
      error instanceof Error ? error.message : "Unknown cleanup error"
    );
  }

  return result;
}

/**
 * Helper to parse localStorage item
 */
function getAndParseItem<T>(key: string): T {
  const item = localStorage.getItem(key);
  const data = item === null ? [] : JSON.parse(decompressString(item));
  if (!Array.isArray(data)) throw new Error(`Cannot read ${key}. Cleanup stopped.`);
  return data as T;
}

/**
 * Estimate JSON string size
 */
function estimateJsonSize(data: unknown): number {
  return getStringByteSize(JSON.stringify(data));
}

/**
 * Attempt to free up space by removing least recently used items
 */
export function emergencyCleanup(targetFreeBytes: number): StorageCleanupResult {
  const result = cleanupOldData({ maxAgeMs: 7 * 24 * 60 * 60 * 1000 }); // 7 days

  if (result.freedBytes < targetFreeBytes) {
    // More aggressive cleanup if needed
    const moreCleanup = cleanupOldData({ maxAgeMs: 1 * 24 * 60 * 60 * 1000, keepMinItems: 2 });
    result.freedBytes += moreCleanup.freedBytes;
    result.itemsRemoved += moreCleanup.itemsRemoved;
    result.errors.push(...moreCleanup.errors);
  }

  return result;
}

/**
 * Safe storage setter with size validation and optional compression
 */
export function safeSetItem(
  key: string,
  value: string,
  options?: { compress?: boolean }
): { success: boolean; error?: string; compressed?: boolean } {
  const finalValue = options?.compress === false ? value : compressString(value);
  if (finalValue === value && isCompressed(value) && decompressString(value) !== value) {
    return { success: false, error: "Cannot safely save data beginning with the reserved LZ: prefix." };
  }

  // Cleanup is an explicit user action, never a side effect of saving.
  const validation = validateStorageSize(key, finalValue);
  if (!validation.valid) return { success: false, error: validation.error };

  try {
    localStorage.setItem(key, finalValue);
    return { success: true, compressed: finalValue !== value };
  } catch (error) {
    if (error && typeof error === "object" && "name" in error && error.name === "QuotaExceededError") {
      return {
        success: false,
        error: "Browser storage is full. Your saved data is unchanged. Try a smaller edit or free up space.",
      };
    }
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to save to storage",
    };
  }
}

/**
 * Safe storage getter with automatic decompression
 */
export function safeGetItem(key: string): string | null {
  try {
    const value = localStorage.getItem(key);
    if (value && isCompressed(value)) {
      return decompressString(value);
    }
    return value;
  } catch {
    return null;
  }
}

export const storageManager = {
  getStorageUsage,
  getStorageStats,
  validateStorageSize,
  wouldExceedLimit,
  getItemSize,
  formatBytes,
  compressString,
  decompressString,
  isCompressed,
  cleanupOldData,
  emergencyCleanup,
  safeSetItem,
  safeGetItem,
  CONSTANTS: STORAGE_CONSTANTS,
};
