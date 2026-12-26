// Keep the preview backend separate from production. No client-selected hosts.
export const PREVIEW_API = 'https://studypod-preview-santandon.onrender.com';
export const routes = ['/api', '/oauth', '/.well-known', '/mcp'];

function problem(status, error) {
  return Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });
}

async function sendRuntime(request, env, ctx, parts) {
  if (!['GET', 'HEAD'].includes(request.method)) return problem(405, 'Read only');
  const chunks = await Promise.all(parts.map(({ path }) =>
    env.ASSETS.fetch(new URL(path, request.url), { redirect: 'manual' })
  ));
  if (chunks.some((r, i) => r.status !== 200 || !r.body ||
      (r.headers.has('content-length') && Number(r.headers.get('content-length')) !== parts[i].size) ||
      r.headers.get('content-type')?.includes('text/html'))) {
    return problem(503, 'Audio runtime is unavailable');
  }
  const size = parts.reduce((n, p) => n + p.size, 0);
  const headers = {
    'content-type': 'application/wasm', 'content-length': String(size),
    'cross-origin-resource-policy': 'same-origin', 'x-content-type-options': 'nosniff',
    'cache-control': new URL(request.url).pathname.startsWith('/assets/speech/')
      ? 'public, max-age=0, must-revalidate' : 'public, max-age=31536000, immutable'
  };
  if (request.method === 'HEAD') {
    for (const chunk of chunks) ctx.waitUntil(chunk.body.cancel());
    return new Response(null, { headers });
  }
  // Stream in order with backpressure. Never concatenate the module in Worker memory.
  const stream = new FixedLengthStream(size);
  ctx.waitUntil((async () => {
    for (const [i, chunk] of chunks.entries()) {
      await chunk.body.pipeTo(stream.writable, { preventClose: i + 1 < chunks.length });
    }
  })());
  return new Response(stream.readable, { headers });
}

export async function forward(request, origin, send = fetch) {
  if (origin !== PREVIEW_API) return problem(503, 'StudyPod API is not configured');
  const url = new URL(request.url);
  const source = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
  if ((source && source !== url.origin) || (write && site && site !== 'same-origin') ||
      (write && !source && site !== 'same-origin' && request.headers.has('cookie'))) {
    return problem(403, 'Use StudyPod from the same site');
  }
  // The browser checks its HttpOnly session on every visit. A guest has
  // nothing to refresh. Never short-circuit a token, even a refresh-only one.
  if (request.method === 'GET' && url.pathname === '/api/user/profile' &&
      request.headers.get('authorization') === 'Bearer COOKIE_SESSION' &&
      !/(?:^|;)\s*(?:accessToken|refreshToken)\s*=/.test(request.headers.get('cookie') || '')) {
    const guest = problem(401, 'No active session');
    guest.headers.set('x-studypod-session', 'absent');
    return guest;
  }
  const target = new URL(origin);
  target.pathname = url.pathname;
  target.search = url.search;
  if (url.pathname === '/api/youtube-edge') {
    const id = url.searchParams.get('videoId') || '';
    if (!/^[\w-]{11}$/.test(id)) return problem(400, 'Invalid video ID');
    target.pathname = '/api/youtube/youtube-transcript';
    target.search = new URLSearchParams({
      url: 'https://www.youtube.com/watch?v=' + id,
      language: url.searchParams.get('language') || 'en'
    }).toString();
  }
  const headers = new Headers();
  for (const name of ['accept', 'accept-language', 'authorization', 'content-type', 'cookie',
    'if-none-match', 'range', 'if-range', 'mcp-protocol-version', 'mcp-session-id',
    'last-event-id', 'idempotency-key']) {
    if (request.headers.has(name)) headers.set(name, request.headers.get(name));
  }
  if (source) headers.set('origin', target.origin);
  if (site === 'same-origin') headers.set('sec-fetch-site', site);
  const response = await send(target.href, {
    method: request.method, headers, body: request.body, redirect: 'manual',
    cache: 'no-store'
  });
  const out = new Headers(response.headers);
  for (const name of [...out.keys()]) {
    if (name.startsWith('access-control-') || name === 'refresh') out.delete(name);
  }
  out.set('cache-control', 'private, no-store');
  out.set('x-content-type-options', 'nosniff');
  // The preview has a single authenticated transcript handler. Both paths
  // enforce quota and record successful imports at the server.
  if (target.pathname === '/api/youtube/youtube-transcript') {
    out.set('x-studypod-transcript-route', 'shared');
  }
  if (out.has('location')) {
    const dest = new URL(out.get('location'), target);
    if (dest.origin === target.origin) {
      out.set('location', url.origin + dest.pathname + dest.search + dest.hash);
    } else if (!url.pathname.startsWith('/oauth/')) {
      return problem(502, 'Unexpected redirect');
    }
  }
  if (out.get('content-type')?.includes('text/html') && !url.pathname.startsWith('/oauth/')) {
    return problem(502, 'StudyPod is waking up. Please try again shortly.');
  }
  return new Response(response.body, { status: response.status, headers: out });
}

async function serve(request, env, ctx, url) {
  const path = url.pathname;
  try {
    if (Object.hasOwn(env.RUNTIMES, path)) return await sendRuntime(request, env, ctx, env.RUNTIMES[path]);
    if (routes.some(p => path === p || path.startsWith(p + '/'))) return await forward(request, env.API_ORIGIN);
    const asset = await env.ASSETS.fetch(request);
    // Reserve the SPA shell for page visits. Missing scripts and audio must fail.
    if (asset.status !== 404 || !['GET', 'HEAD'].includes(request.method) ||
        path.startsWith('/assets/') || path.startsWith('/runtime/') ||
        !(request.headers.get('accept')?.includes('text/html') ||
          request.headers.get('sec-fetch-mode') === 'navigate' || !path.split('/').pop().includes('.'))) return asset;
    return await env.ASSETS.fetch(new URL('/', url), { method: request.method });
  } catch {
    return problem(502, 'StudyPod is temporarily unavailable. Please retry.');
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      if (!['GET', 'HEAD'].includes(request.method)) return problem(403, 'HTTPS required');
      url.protocol = 'https:';
      return Response.redirect(url.href, 308);
    }
    const result = await serve(request, env, ctx, url);
    if (url.protocol !== 'https:') return result;
    const response = new Response(result.body, result);
    response.headers.set('strict-transport-security', 'max-age=31536000');
    return response;
  }
};
