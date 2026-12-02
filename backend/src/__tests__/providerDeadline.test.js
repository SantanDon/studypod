import { afterEach, expect, it, vi } from 'vitest';
import { generateWithPersonalProvider, registerProviderDeadline } from '../services/personalProviderService.js';

const context = { provider: 'groq', key: 'fixture-only', model: 'fixture' };
const generate = (options = {}) => generateWithPersonalProvider(context, { messages: [], ...options });
const waitForAbort = (_url, { signal }) => new Promise((_, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('shares a single timer, refuses excess work before fetch and reuses slots after cancellation and success', async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn(waitForAbort);
  vi.stubGlobal('fetch', fetchMock);
  const releases = Array.from({ length: 255 }, () => registerProviderDeadline(new AbortController(), 60_000));
  const caller = new AbortController();
  try {
    const pending = generate({ signal: caller.signal });
    expect(vi.getTimerCount()).toBe(1);
    await expect(generate()).rejects.toMatchObject({ code: 'PERSONAL_PROVIDER_BUSY', status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    caller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'PERSONAL_PROVIDER_TIMEOUT' });
    fetchMock.mockImplementation(async () => Response.json({ choices: [{ message: { content: 'answer' } }] }));
    await expect(generate()).resolves.toMatchObject({ answer: 'answer' });
    await expect(generate()).resolves.toMatchObject({ answer: 'answer' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    caller.abort();
    releases.forEach((release) => release());
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('expires only the request whose deadline passed and stops the clock after the final request settles', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval'] });
  vi.stubGlobal('fetch', vi.fn(waitForAbort));
  const short = expect(generate({ timeoutMs: 5 })).rejects.toMatchObject({ code: 'PERSONAL_PROVIDER_TIMEOUT' });
  const long = expect(generate({ timeoutMs: 25 })).rejects.toMatchObject({ code: 'PERSONAL_PROVIDER_TIMEOUT' });
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(10);
  await short;
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(20);
  await long;
  expect(vi.getTimerCount()).toBe(0);
});
