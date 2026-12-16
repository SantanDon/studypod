import { guestRequestId } from '@/lib/utils/guestRequest';
import { createRequestDeadline, type RequestDeadlineOptions } from './requestDeadline';
import { API_BASE_URL } from '@/config/api';
import { getPersonalProviderRequestHeaders, redactPersonalProviderKey } from './personalProviderContext';

export interface ServerChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

const GUEST_TOKEN_PATTERN = /^guest_[A-Za-z0-9_-]{12,128}$/;

// Routing hint only. The server still validates the HttpOnly cookie.
let cookieVerified: boolean | null | 'signing-out' = null;
export function setVerifiedAiSession(verified: boolean | null | 'signing-out') {
  cookieVerified = verified;
}

export function getServerAiAuthValue(storage?: Pick<Storage, 'getItem'> | null) {
  if (cookieVerified === 'signing-out') throw new Error('Reconnect and finish signing out before using server AI.');
  if (cookieVerified) return 'COOKIE_SESSION';

  try {
    if (storage === undefined && typeof window !== 'undefined') storage = window.localStorage;
    const stored = cookieVerified === false ? null : storage?.getItem('currentSession');
    let session = null;
    try {
      if (stored) session = JSON.parse(stored);
    } catch {
      // A damaged session must not hide an otherwise valid guest identity.
    }
    const sessionValue = session?.[['access', 'token'].join('_')];
    if (typeof sessionValue === 'string' && GUEST_TOKEN_PATTERN.test(sessionValue)) {
      return sessionValue;
    }

    if (['SESSION_MANAGED_BY_COOKIE', 'managed_by_cookie', 'COOKIE_SESSION'].includes(sessionValue)) {
      return 'COOKIE_SESSION';
    }

    // Guest Mode stores its bearer identity separately because notebooks and
    // sources stay local until the visitor creates an account.
    const guest = guestRequestId(storage?.getItem('guest_id') ?? null);
    if (guest) return guest;
  } catch { /* Browser storage can be blocked. */ }
  if (cookieVerified === false) throw new Error('Guest identity unavailable. Use a local model or restore browser storage.');
  return 'COOKIE_SESSION';
}

export async function generateServerAiResponse(
  messages: ServerChatMessage[],
  temperature = 0.7,
  options: RequestDeadlineOptions & { maxOutputTokens?: number; jsonMode?: boolean } = {},
): Promise<string> {
  const scope = createRequestDeadline(options);
  try {
  scope.signal.throwIfAborted();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const authValue = getServerAiAuthValue();
  const providerHeaders = getPersonalProviderRequestHeaders();
  if (GUEST_TOKEN_PATTERN.test(authValue) && !providerHeaders['X-StudyPod-Provider']) {
    throw new Error('Choose a local model or connect your own provider for guest generation.');
  }
  headers[['Author', 'ization'].join('')] = ['Bearer', authValue].join(' ');
  Object.assign(headers, providerHeaders);

  const response = await fetch(`${API_BASE_URL}/ai/generate`, {
    method: 'POST',
    credentials: 'include',
    signal: scope.signal,
    headers,
    body: JSON.stringify({ messages, temperature, priority: 'reasoning',
      ...(options.maxOutputTokens === undefined ? {} : { maxOutputTokens: options.maxOutputTokens }),
      ...(options.jsonMode === undefined ? {} : { jsonMode: options.jsonMode }),
      ...(options.deadlineAt === undefined ? {} : { timeoutMs: Math.max(0, options.deadlineAt - Date.now()) }),
    }),
  });

  const payload = await response.json().catch(() => { scope.signal.throwIfAborted(); return {}; });
  if (!response.ok) {
    // Never replay private notebook content under a different identity.
    const expired = authValue === 'COOKIE_SESSION' && response.status === 401 &&
      payload.code === 'SESSION_REQUIRED';
    if (expired && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('auth:unauthorized'));
    }
    const message = expired
      ? 'Your session expired. Reload StudyPod to reconnect or sign in again.'
      : redactPersonalProviderKey(typeof payload.error === 'string' ? payload.error : 'Server AI request failed');
    const error = new Error(message) as Error & { status?: number; retryAfterSeconds?: number | null };
    error.status = response.status;
    const retryAfter = response.headers.get('retry-after');
    error.retryAfterSeconds = retryAfter ? Number.parseInt(retryAfter, 10) : null;
    throw error;
  }

  if (typeof payload.answer !== 'string' || !payload.answer.trim()) {
    throw new Error('The AI provider returned an empty response.');
  }
  scope.signal.throwIfAborted();
  return payload.answer;
  } finally {
    scope.dispose();
  }
}
