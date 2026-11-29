import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import { config } from '../../config';
import { AppError, ValidationError } from '../errors';
import { logger } from '../logger';
import { requireAccess } from '../security/access';

type Source = 'body' | 'query' | 'params';

/** Validates and replaces req[source] with the parsed (coerced, defaulted) value. */
export function validate<T extends ZodTypeAny>(schema: T, source: Source = 'body'): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) {
      return next(new ValidationError('Request validation failed', result.error.flatten()));
    }
    (req as any)[source] = result.data as z.infer<T>;
    next();
  };
}

export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

export function notFoundHandler(_req: Request, _res: Response, next: NextFunction) {
  next(new AppError(404, 'ROUTE_NOT_FOUND', 'Route not found'));
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  if (err instanceof ZodError) {
    return res
      .status(400)
      .json({ error: { code: 'VALIDATION_ERROR', message: 'Request validation failed', details: err.flatten() } });
  }
  if ((err as any)?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Malformed JSON body' } });
  }
  logger.error({ err }, 'Unhandled error');
  return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
}

/**
 * Every router calls this. It accepts a valid API key or the signed session of an allowed GitHub login, and fails
 * closed on a deployed server with no access control configured (see src/shared/security/access.ts). Evaluated per
 * request so tests and operators can change keys without rebuilding the router.
 */
export const requireApiKey = requireAccess;

/** Small in-memory fixed-window limiter keyed by API key or IP. Per-process only; use a gateway for multi-node limits. */
export function rateLimit(opts: { windowMs?: number; max?: number } = {}): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req, res, next) => {
    const windowMs = opts.windowMs ?? config.auth.rateLimitWindowMs;
    const max = opts.max ?? config.auth.rateLimitMax;
    if (max <= 0) return next();
    const key = req.header('x-api-key') ?? req.ip ?? 'unknown';
    const now = Date.now();
    let h = hits.get(key);
    if (!h || h.resetAt <= now) {
      h = { count: 0, resetAt: now + windowMs };
      hits.set(key, h);
      if (hits.size > 10000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    }
    h.count += 1;
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - h.count)));
    if (h.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((h.resetAt - now) / 1000)));
      return next(new AppError(429, 'RATE_LIMITED', 'Too many requests'));
    }
    next();
  };
}
