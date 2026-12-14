import { createHash } from "node:crypto";

// Keep a local voice audition to one short passage, even for PDFs without paragraph breaks.
export function narrationPreview(text) {
  const passage = (text.split(/\n{2,}/).find(p => p.trim().length >= 180) ?? text).trim();
  if (passage.length <= 180) return passage;
  const prefix = passage.slice(0, 180);
  const sentences = [...prefix.matchAll(/[.!?…]["'”’)]*(?=\s)/gu)];
  const end = sentences.at(-1);
  if (end && end.index >= 80) return prefix.slice(0, end.index + end[0].length);
  return prefix.replace(/\s+\S*$/u, "").trimEnd() || prefix;
}

export function previewCacheKey(ownerId, inputs) {
  if (!ownerId) throw new Error("Preview requires an owner");
  const hash = createHash("sha256").update(JSON.stringify([ownerId, inputs])).digest("hex");
  return "preview_" + hash + ".wav";
}

const active = new Set();
export async function runPreview(ownerId, generate) {
  if (active.has(ownerId)) return false;
  active.add(ownerId);
  try {
    await generate();
    return true;
  } finally {
    active.delete(ownerId);
  }
}
