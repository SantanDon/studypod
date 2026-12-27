// Keep in sync with SOURCE_PROCESSING_STATUSES in src/lib/sources/sourceProcessing.ts.
const statuses = new Set([
  "pending", "uploading", "extracting", "processing", "indexing",
  "completed", "ready", "degraded", "failed", "cancelled",
]);

export function initialSourceStatus(source) {
  const explicit = source.processing_status ?? source.processingStatus;
  if (explicit != null) return statuses.has(explicit) ? explicit : null;
  const inline = source.type === "text" && !source.file_path && !source.filePath &&
    !source.url && typeof source.content === "string" && source.content.trim().length > 0;
  return inline ? "completed" : "pending";
}
