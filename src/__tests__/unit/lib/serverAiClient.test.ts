import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateServerAiResponse, getServerAiAuthValue, setVerifiedAiSession } from '@/lib/ai/serverAiClient';
import { clearPersonalProviderConnection, connectPersonalProvider } from '@/lib/ai/personalProviderContext';

afterEach(() => {
  clearPersonalProviderConnection();
  setVerifiedAiSession(null);
  vi.unstubAllGlobals();
});

function storageWith(values: Record<string, string | null>) {
  return {
    getItem(key: string) {
      return values[key] ?? null;
    },
  };
}

const guestCredential = (character: string) =>
  ['guest', character.repeat(36)].join('_');
const sessionKey = ['access', 'token'].join('_');

describe('server AI authentication', () => {
  it('uses the standalone Guest Mode identity when no signed-in session exists', () => {
    const guestId = guestCredential('a');
    expect(
      getServerAiAuthValue(
        storageWith({ currentSession: null, guest_id: guestId }),
      ),
    ).toBe(guestId);
  });

  it('keeps supporting a guest credential stored in a legacy session', () => {
    const legacyGuestId = guestCredential('b');
    expect(
      getServerAiAuthValue(
        storageWith({
          currentSession: JSON.stringify({ [sessionKey]: legacyGuestId }),
          guest_id: guestCredential('c'),
        }),
      ),
    ).toBe(legacyGuestId);
  });

  it.each(['SESSION_MANAGED_BY_COOKIE', 'managed_by_cookie', 'COOKIE_SESSION'])(
    'prioritizes %s until sign-out without losing the guest identity', marker => {
      const values = { guest_id: guestCredential('d'), currentSession: JSON.stringify({ [sessionKey]: marker }) };
      const storage = storageWith(values);
      expect(getServerAiAuthValue(storage)).toBe('COOKIE_SESSION');
      values.currentSession = '';
      expect(getServerAiAuthValue(storage)).toBe(values.guest_id);
      values.currentSession = '{';
      expect(getServerAiAuthValue(storage)).toBe(values.guest_id);
    },
  );

  it('offers recovery on session expiry without replaying account messages as a guest', async () => {
    const currentSession = JSON.stringify({ [sessionKey]: 'SESSION_MANAGED_BY_COOKIE' });
    vi.stubGlobal('localStorage', storageWith({ currentSession, guest_id: guestCredential('z') }));
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'Please reconnect', code: 'SESSION_REQUIRED' }), { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(generateServerAiResponse([{ role: 'user', content: 'Hello' }])).rejects.toThrow(/Reload StudyPod/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not forward malformed guest identifiers', () => {
    expect(
      getServerAiAuthValue(
        storageWith({
          currentSession: null,
          guest_id: ['guest', 'short'].join('_'),
        }),
      ),
    ).toBe('COOKIE_SESSION');
  });

  it('uses the cookie sentinel for normal signed-in sessions', () => {
    expect(
      getServerAiAuthValue(
        storageWith({
          currentSession: JSON.stringify({ [sessionKey]: 'managed_by_cookie' }),
          guest_id: null,
        }),
      ),
    ).toBe('COOKIE_SESSION');
  });
});

describe('personal provider routing', () => {
  it('keeps guest messages on this device without an explicit provider', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('localStorage', storageWith({ currentSession: null, guest_id: guestCredential('a') }));
    await expect(generateServerAiResponse([{ role: 'user', content: 'private' }])).rejects.toThrow('local model');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('passes the selected personal provider for guest chat', async () => {
    vi.stubGlobal('localStorage', storageWith({ guest_id: guestCredential('p') }));
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ answer: 'Generated' }) });
    vi.stubGlobal('fetch', fetchMock);
    connectPersonalProvider('groq', 'groq-secret', 'llama-test');

    await expect(generateServerAiResponse([{ role: 'user', content: 'Hello' }])).resolves.toBe('Generated');
    const [, options] = fetchMock.mock.calls[0];
    expect(options.headers).toMatchObject({
      'X-StudyPod-Provider': 'groq',
      'X-StudyPod-Api-Key': 'groq-secret',
      'X-StudyPod-Model': 'llama-test',
    });
    expect(options.body).not.toContain('groq-secret');
    expect(JSON.parse(options.body)).not.toHaveProperty('maxOutputTokens');
    expect(JSON.parse(options.body)).not.toHaveProperty('jsonMode');
  });

  it('forwards explicit structured output controls to the server', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ answer: '{}' }) });
    vi.stubGlobal('fetch', fetchMock);
    await generateServerAiResponse([{ role: 'user', content: 'Return JSON.' }], 0.7, { maxOutputTokens: 4096, jsonMode: true });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ maxOutputTokens: 4096, jsonMode: true });
  });
});

it('never falls back to a cookie for a known guest without usable storage', async () => {
  setVerifiedAiSession(false);
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  expect(() => getServerAiAuthValue(null)).toThrow('Guest identity unavailable');
  vi.stubGlobal('localStorage', storageWith({ guest_id: 'broken' }));
  await expect(generateServerAiResponse([])).rejects.toThrow('Guest identity unavailable');
  vi.stubGlobal('localStorage', { getItem() { throw new Error('Denied'); } });
  await expect(generateServerAiResponse([])).rejects.toThrow('Guest identity unavailable');
  expect(fetchMock).not.toHaveBeenCalled();
});
