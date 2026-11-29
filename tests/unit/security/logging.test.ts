import { Writable } from 'node:stream';
import express from 'express';
import pino from 'pino';
import pinoHttp from 'pino-http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { REDACT_PATHS } from '../../../src/shared/logger';

/** Mirrors the request logger in app.ts: what reaches the hosting logs for one request. */
describe('request logs', () => {
  it('never contain an API key, a cookie, an authorization header or an OAuth code', async () => {
    const lines: string[] = [];
    const sink = new Writable({ write: (chunk, _e, cb) => { lines.push(String(chunk)); cb(); } });
    const logger = pino({ level: 'info', redact: { paths: REDACT_PATHS, censor: '[redacted]' } }, sink);
    const app = express();
    app.use(pinoHttp({
      logger,
      serializers: {
        req: (req: { id?: unknown; method?: string; url?: string }) => ({ id: req.id, method: req.method, path: String(req.url ?? '').split('?')[0] }),
        res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
      },
    }));
    app.get('/api/v1/gsc/callback', (_req, res) => res.status(302).set('location', '/analyze/').end());
    await request(app).get('/api/v1/gsc/callback?code=4/OAUTH-CODE-VALUE&state=STATE-VALUE').set('x-api-key', 'KEY-VALUE').set('authorization', 'Bearer TOKEN-VALUE').set('cookie', 'rp_session=COOKIE-VALUE');
    const out = lines.join('');
    expect(out).toContain('/api/v1/gsc/callback');
    for (const secret of ['OAUTH-CODE-VALUE', 'STATE-VALUE', 'KEY-VALUE', 'TOKEN-VALUE', 'COOKIE-VALUE']) expect(out).not.toContain(secret);
  });

  it('censors credential fields wherever a logged object carries them', () => {
    const lines: string[] = [];
    const sink = new Writable({ write: (chunk, _e, cb) => { lines.push(String(chunk)); cb(); } });
    pino({ redact: { paths: REDACT_PATHS, censor: '[redacted]' } }, sink).info({ ctx: { token: 'T1', refreshToken: 'R1', privateKey: 'P1', clientSecret: 'C1', note: 'kept' } }, 'x');
    const out = lines.join('');
    expect(out).toContain('kept');
    for (const s of ['T1', 'R1', 'P1', 'C1']) expect(out).not.toContain(`"${s}"`);
  });
});
