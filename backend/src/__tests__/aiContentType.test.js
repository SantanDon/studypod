import { expect, it, vi } from 'vitest';
import express from 'express';
import { once } from 'node:events';
import router from '../routes/ai.js';

vi.mock('../middleware/auth.js', () => ({
  authenticateToken: (_req, res) => res.sendStatus(401),
  requireScope: () => (_req, _res, next) => next(),
}));
vi.mock('../services/titanProvider.js', () => ({ dispatchToTitan: vi.fn() }));

it('rejects browser form posts before auth and accepts JSON for authentication', async () => {
  const server = express().use(router).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    for (const path of ['/generate', '/provider/test']) {
      for (const type of ['application/x-www-form-urlencoded', 'text/plain', 'application/json']) {
        const response = await fetch('http://127.0.0.1:' + server.address().port + path, {
          method: 'POST', headers: { 'Content-Type': type }, body: '{}',
        });
        await response.text();
        expect(response.status).toBe(type === 'application/json' ? 401 : 415);
      }
    }
  } finally {
    server.close();
  }
}, 20000);
