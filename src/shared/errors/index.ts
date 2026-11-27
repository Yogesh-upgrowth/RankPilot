export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: unknown) {
    super(400, 'VALIDATION_ERROR', message, details);
  }
}

export class NotFoundError extends AppError {
  constructor(what: string) {
    super(404, 'NOT_FOUND', `${what} not found`);
  }
}

/** Raised when a URL fails SSRF / policy checks. Never retried. */
export class UnsafeUrlError extends AppError {
  constructor(message: string) {
    super(400, 'UNSAFE_URL', message);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message: string) {
    super(503, 'SERVICE_UNAVAILABLE', message);
  }
}

/** Network/fetch-level failure. `retryable` drives the crawler's backoff logic. */
export class FetchError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
    public readonly kind: 'timeout' | 'network' | 'too_large' | 'redirect' | 'unsafe' | 'content_type' = 'network',
  ) {
    super(message);
    this.name = 'FetchError';
  }
}
