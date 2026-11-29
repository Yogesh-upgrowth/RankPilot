import pino from 'pino';
import { config } from '../../config';

/**
 * Logs never carry credentials: request logs keep only method, path and status (see app.ts), and these paths are
 * censored wherever they appear in a logged object.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers["x-vercel-protection-bypass"]',
  'res.headers["set-cookie"]',
  '*.apiKey',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.refreshTokenEnc',
  '*.privateKey',
  '*.clientSecret',
  '*.password',
  '*.secret',
];

export const logger = pino({
  level: config.logLevel,
  redact: { paths: REDACT_PATHS, censor: '[redacted]' },
  ...(config.env === 'development'
    ? { transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss' } } }
    : {}),
});
