# Coding standards

- TypeScript strict, CommonJS output, Node 20+. Keep modules self-contained under `src/modules/<name>`; shared code only in `src/shared`.
- Validate every external input with zod (`validators/`); never trust request bodies, HTML, JSON-LD or API responses.
- Services take dependencies as arguments/constructor params (see `CrawlEngine`, `ScrapeService`) so they are testable with fakes.
- All outbound HTTP to user-supplied URLs goes through `utils/safeHttp.ts`. Never call `fetch`/`http` directly with such URLs.
- No site-specific selectors (classes/ids) in extractors. Use semantic HTML, meta conventions, structured data.
- Represent missing data explicitly (`null`, `[]`, `not_evaluated`, `available:false`); never invent or zero-fill.
- Errors: throw `AppError` subclasses at API boundaries, `FetchError` (with `retryable`) in the fetch layer. Log with pino; no secrets in logs.
- Config only via `src/config` (env). Add new variables to `.env.example`.
- Tests: Vitest. Every extractor/scoring rule gets a fixture-backed test; every bug gets a regression test. Run `npm test` and `npm run typecheck` before declaring work done.
- Comments explain *why* (trade-offs, non-obvious constraints), not what.
- Changing the output contract: bump `SCHEMA_VERSION` for breaking changes and update `docs/future-agents.md`.
