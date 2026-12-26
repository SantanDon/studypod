import { z } from 'zod';
import { GUEST_LIMITS } from '@/lib/utils/contextUtils';
import { guestRequestId } from '@/lib/utils/guestRequest';
import { SOURCE_PROCESSING_STATUSES } from '@/lib/sources/sourceProcessing';
import { decompressString } from './storageManager';

const collections = ['sources', 'notes', 'chat_messages', 'notebooks'] as const;
const invalid = 'Choose a complete StudyPod guest notebook backup from one guest.';
const format = 'studypod-guest-v1';
const maxLength = 10 * 1024 * 1024;
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).refine(value => !(value in Object.prototype));
const record = { id, created_at: z.string().optional() };
const titled = { ...record, title: z.string(), updated_at: z.string().optional() };
const child = { notebook_id: id };
const metadata = z.record(z.string(), z.unknown()).optional();

// Whitelist portable fields. Device audio, account credentials and join codes
// are not portable. The browser's guest ID also serves as a request credential.
const schema = z.object({
  notebooks: z.array(z.object({
    ...titled, user_id: z.string(), description: z.string().nullish(), icon: z.string().nullish(),
    generation_status: z.enum(['pending', 'processing', 'completed', 'failed']).optional(),
    example_questions: z.array(z.string()).nullish(),
  })).min(1).max(GUEST_LIMITS.notebooks),
  sources: z.array(z.object({
    ...titled, ...child, type: z.enum(['pdf', 'text', 'website', 'youtube', 'audio', 'image',
      'ebook', 'tweet', 'multiple-websites', 'video', 'copied-text', 'doc']),
    content: z.string().nullish(), summary: z.string().nullish(), metadata,
    url: z.string().refine(value => !value || /^https?:\/\//i.test(value)).nullish(),
    file_size: z.number().nonnegative().nullish(), processing_status: z.enum(SOURCE_PROCESSING_STATUSES).optional(),
  })),
  notes: z.array(z.object({
    ...titled, ...child, content: z.string(), source_type: z.enum(['user', 'ai_response']).optional(),
    extracted_text: z.string().nullish(), metadata,
  })),
  chat_messages: z.array(z.object({
    ...record, ...child, response: z.string(), citations: z.unknown().optional(),
    message: z.union([z.string(), z.object({ type: z.enum(['human', 'ai']), content: z.string() })]),
  })),
});

function owner() {
  const value = localStorage.getItem('guest_id');
  if (!value || !guestRequestId(value)) throw new Error('Open a guest session before managing guest notebooks.');
  return value;
}

function parse(text: string) {
  try {
    return JSON.parse(text, (key, value) => {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error(invalid);
      return value;
    });
  } catch { throw new Error(invalid); }
}

// Older downloads stored raw localStorage strings and null for unused keys.
function rows(value: unknown): Record<string, unknown>[] {
  if (value === null) return [];
  const items = typeof value === 'string' ? parse(decompressString(value)) : value;
  if (!Array.isArray(items) || items.length > 10000 ||
      items.some(item => !item || typeof item !== 'object' || Array.isArray(item))) throw new Error(invalid);
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error(invalid);
  return items;
}

function library(input: Record<string, unknown>, filterOwner?: string) {
  let notebooks = rows(input.notebooks);
  if (filterOwner) notebooks = notebooks.filter(book => book.user_id === filterOwner);
  if (filterOwner && !notebooks.length) throw new Error('There are no guest notebooks to download in this browser.');
  const ids = new Set(notebooks.map(book => book.id));
  const children = (value: unknown) => {
    const items = rows(value);
    const selected = items.filter(item => ids.has(item.notebook_id));
    if (!filterOwner && items.length !== selected.length) throw new Error(invalid);
    if (selected.some(item => item.user_id !== undefined && item.user_id !== notebooks[0]?.user_id)) {
      throw new Error(invalid);
    }
    return selected;
  };
  const result = schema.safeParse({
    notebooks, sources: children(input.sources), notes: children(input.notes), chat_messages: children(input.chat_messages),
  });
  if (!result.success) throw new Error(invalid);
  for (const notebook of result.data.notebooks) {
    const sources = result.data.sources.filter(source => source.notebook_id === notebook.id);
    const guides = sources.filter(source => source.metadata?.revisionPlanner === true).length;
    if (guides > 1 || sources.length - guides > GUEST_LIMITS.sourcesPerNotebook) throw new Error(invalid);
  }
  return result.data;
}

export function exportGuestNotebooks() {
  const active = owner();
  const fields = Object.fromEntries(collections.map(key => [key, localStorage.getItem(key)]));
  const data = library(fields, active);
  return { format, exportedAt: new Date().toISOString(), ...data,
    notebooks: data.notebooks.map(book => ({ ...book, user_id: 'guest' })) };
}

export function restoreGuestNotebooks(text: string, confirmCount: (count: number) => boolean): boolean {
  if (text.length > maxLength) throw new Error('Choose a guest backup up to 10 MB.');
  const active = owner();
  const input = parse(text);
  if (!input || typeof input !== 'object' || (input.format !== undefined && input.format !== format)) {
    throw new Error(invalid);
  }
  const data = library(input);
  const original = data.notebooks[0].user_id;
  const validOwner = input.format === format ? original === 'guest'
    : guestRequestId(original) && (original.startsWith('guest_') || original === active);
  if (!validOwner || data.notebooks.some(book => book.user_id !== original)) throw new Error(invalid);
  for (const book of data.notebooks) book.user_id = active;

  const before = new Map(collections.map(key => [key, localStorage.getItem(key)]));
  if ([...before.values()].some(raw => rows(raw).length)) {
    throw new Error('Restore requires an empty browser library. Your existing notebooks and notes are unchanged.');
  }
  if (!confirmCount(data.notebooks.length)) return false;
  if (active !== owner() || collections.some(key => localStorage.getItem(key) !== before.get(key))) {
    throw new Error('The browser library changed. Check your notebooks before trying again.');
  }

  // Write the index last. Never invoke automatic quota cleanup during restore.
  const saved: (typeof collections[number])[] = [];
  try {
    for (const key of collections) {
      localStorage.setItem(key, JSON.stringify(data[key]));
      saved.push(key);
    }
  } catch {
    for (const key of saved.reverse()) {
      const raw = before.get(key);
      if (raw == null) localStorage.removeItem(key);
      else localStorage.setItem(key, raw);
    }
    throw new Error('Restore failed. Check browser storage space and try again.');
  }
  return true;
}
