# What Agent 1 cannot tell you

An audit is evidence from **one page, fetched once, by our scanner**, compared with **Google's published guidance**. Reading
it correctly depends on knowing what it cannot see. Every report repeats the relevant limitations; this is the full list.

## It is not Google

* **Scores are not Google scores.** Google has no SEO score or AIO score. Ours are an internal summary of checks and do not
  predict rankings. A page can score 95 and rank nowhere, or score 60 and rank well.
* **Meeting every requirement and best practice does not guarantee that Google crawls, indexes or shows a page.** Google says so
  in Search Essentials and in the AI documentation.
* **Our fetching and rendering are not Google's.** We render JavaScript pages in headless Chromium only when the plain HTML lacks
  its content. Googlebot's rendering queue, timeouts and resource limits differ.
* **We do not impersonate Googlebot**, so we cannot see what Googlebot is served (cloaking) and we may be blocked where Googlebot
  is not (and the reverse). A 401/403/429 to our scanner is reported as "could not be read", not as a Google-visible failure.

## One page only

* **Site-wide signals are out of scope**: duplicate titles or descriptions across the site, inbound internal links, orphan pages,
  site architecture, crawl budget, scaled-content patterns. The audit sees outgoing links only.
* **No crawl history**: we cannot tell whether a page has been indexed, what Google chose as canonical, or how it performs. That
  needs Search Console (URL Inspection, Page indexing, Performance and the generative-AI report), which is the site owner's data.

## What is judged by a heuristic

Heuristics give evidence and a confidence, not certainty. Their thresholds are in `docs/seo/scoring-config.json` and are internal
guide values, not Google rules (Google states no length limit for titles or descriptions, no ideal word count, no keyword density).

| Check | How it is judged | Known weakness |
|---|---|---|
| Title descriptive / reflects content (ONP-002, ONP-004) | length, generic-word list, overlap with H1/content terms | a short brand title is flagged although some sites intend it; overlap ignores synonyms and non-English text |
| Meta description quality (ONP-006) | length and not-equal-to-title | length guide values only |
| Keyword placement (SI-001–003) | word match with simple plural handling | Google also matches synonyms, so "missing" is a warning, never a failure of the page |
| Authorship / dates (CQ-004/005) | meta tags, JSON-LD, `rel=author`, bylines, `<time>` | unusual markup is missed; a present value is not verified as true |
| Keyword stuffing (SPM-001) | extreme single-term or phrase share in long text | a page about one narrow subject legitimately repeats it |
| Hidden text (SPM-002) | **inline** styles only | CSS classes, colour-on-colour and off-screen positioning in stylesheets are not inspected |
| Soft 404 (TECH-011) | "not found" wording plus very little content | a real page titled "404 errors explained" is guarded by the content threshold but could still be flagged |
| Readability (AIO-004) | Flesch reading ease, English only | crude proxy; specialist text scores low legitimately |
| Structured-data validation (SD-004/005) | Google's own Required / Recommended property tables, read from 31 feature pages into `structured-data-types.json` (`npm run script:ingest-sd`); an item passes if it meets at least one non-beta, non-merchant definition of its type | types Google gives no table for (for example WebSite, ContactPoint) are listed as not checked; the page-title overlap is not a rich-result test; the tables are only as current as the last ingest, so refresh and review the diff when Google changes a page |
| Markup matches the page (SD-006) | the marked-up name/headline appears in the page text | Google notes these guidelines are not fully testable by tools |
| Lazy-loaded images (TECH-015) | `data-src` with no `src` | our render does not scroll; Google's may load them |
| Head validity (TECH-018) | metadata tags found outside `<head>` after standard HTML parsing | Google's parser may differ in rare cases |
| JavaScript-changed meta (TECH-020) | title, description, canonical and robots in the plain HTML vs the rendered page | only possible when the page was rendered; a legitimate client-side update still counts as a change |
| hreflang (TECH-023/024) | code format, URL form, self-reference, conflicts; return links by fetching up to 4 alternates | hreflang in HTTP headers or sitemaps is not read; an alternate that is a JavaScript app shell is reported as unverified, never as missing |
| Favicon (TECH-022) | a `<link rel=icon>` on the home page, or `/favicon.ico` present | image size/shape and Googlebot-Image access are not verified |
| Pagination (TECH-025) | `?page=N`, `?p=N`, `/page/N` URLs whose canonical points to page 1 | other pagination schemes are not recognised |
| URL structure (ONP-012, LNK-006) | fragment routes, session-ID parameters, underscores, unusual parameter separators in the page URL and `#/` links | only the audited page's own URL and its `<a href>` links |
| User-content and paid links (LNK-007/008) | links in comment/forum/review containers; known affiliate networks and tracking parameters | a heuristic: unusual markup or private paid arrangements are missed |
| Dates (CQ-013) | labelled visible dates vs structured/meta dates by calendar day (1 day allowed for time zones); future dates | unlabelled dates are not compared |

## What is not implemented

`coverage-map.md` classifies every one of the 163 Google Search Central documentation pages found on 2026-11-16: 73 have rules
(or their property tables are read directly), 90 are not audited, each with a stated reason (knowledge base 1.2.0). What was added
in 1.2.0, and what each still cannot see:

* **Video** (TECH-026 findability, SD-009 metadata): reads `<video>`/`<embed>`/`<object>` and known-host `<iframe>` embeds; cannot see a video hidden behind other elements or one that needs a click.
* **Images and video files** (TECH-027): evaluates up to 12 images and the video files on the page's own host against robots.txt for Googlebot-Image / Googlebot-Video; other hosts' robots.txt are not read.
* **AMP and Web Stories** (TECH-028, TECH-029): link relations, canonical, noindex and required story attributes; the AMP HTML is **not validated** (Google points to the AMP validator) and the AMP page is not fetched to confirm it links back.
* **Discover** (ONP-013, informational and unscored): large-image preview setting only; image size and subject are not measured, and the X-Robots-Tag header is not read.
* **Sitemaps** (TECH-030, TECH-031): limits, absolute URLs, UTF-8, video/image tags and whether the page is listed. Reads at most 6MB per file and three child sitemaps of an index; mRSS, Atom, RSS, text and news sitemaps are not analysed; listed URLs are not fetched.

Still not audited, because they need several fetches, a visual judgement, a whole-site view or Google-side data:

* **Mobile/desktop parity** (TECH-032) is checked with one extra request using a generic smartphone user agent, compared with the normal request: title, description, canonical, main heading, noindex, amount of text, internal links and structured data. Content hidden by CSS or JavaScript on a phone is not examined, and the tool does not use Googlebot's identity, so cloaking is not detected. **Locale-adaptive pages**, **interstitials** and **dynamic rendering / cloaking tests** still need requests with different languages or identities, or a person.
* **Site moves and whole-site migrations**, large-site crawl budget, duplicate consolidation across URLs: need a crawl of the site (the site-sample audit covers part of this).
* **Search Console data** (indexing status, the canonical Google chose, performance, Core Web Vitals field data without PageSpeed), manual actions and security issues.
* **Safe Browsing / malware / social engineering**, SafeSearch classification, Web Stories content policy and creation best practices (editorial).
* Programmes for specific partner sites (jobs, places, aggregators, package tracking).

## What the scores are

The **weights, status credits and category weights are ours**: Google publishes no weighting. Severity classes follow Google's own
language (a requirement or something that blocks indexing is heavier than a recommendation), but the numbers are an internal
choice documented in `scoring-methodology.md`. Score caps (our own choice) limit a page Google cannot index as itself: noindex or a robots.txt block cap at 40, an empty app shell with no title of its own (TECH-010; an app shell whose title is already in the HTML only warns) or a URL that JavaScript sends elsewhere (TECH-002) cap at 70. Without the optional AI review a healthy page scores 93-100, so differences between
well-built pages are small; use the findings, not the third digit.

## What needs a person (always "not verifiable")

Factual accuracy, distracting ads and interstitials, cloaking, scaled/scraped/thin-affiliate content, rich-result appearance, and
inclusion in Search's generative-AI features. These are listed with the reason; none is ever scored or shown as passed.

## Optional AI-assisted checks

* They run only when asked (`options.aiAssist`), use a configurable provider (never a hard-coded model), and **never replace**
  deterministic checks.
* An AI result can be `passed`, `warning` or `not_verifiable` and **can never `fail`** a rule. A warning must quote the page, and
  the quote is checked against the page text; invented quotes are discarded.
* A language model **cannot verify facts or originality** (no web comparison or plagiarism check is performed). Confidence is the
  model's own uncertainty, not a calibrated probability.
* Page text is treated as untrusted data (wrapped, never followed as instructions). Mock-provider output is synthetic and is never
  used as evidence or scored.

## Core Web Vitals

Only from the PageSpeed Insights API, and only when enabled. **Field** (real-user) data and **lab** (simulated) data are kept
apart; the rule is judged on field data alone and is "not verifiable" when Google has none for the page. No metric is estimated.
Mobile usability beyond the viewport tag is not assessed.

## Link checking

Bounded: up to `AUDIT_LINK_CHECK_MAX` unique destinations (internal first), one request each, within a time budget. A site that
refuses an automated request (401, 403, 405, 429, 999), times out, or returns an unexpected status is **"unverified", never
"broken"**. Only 404, 410, 5xx and definitive DNS failure count as broken.

## Data and privacy

Raw HTML is never stored. A report keeps a truncated text snapshot (`AUDIT_EVIDENCE_MAX_TEXT_CHARS`), capped link/image/JSON-LD
lists, and expires after `AUDIT_RETENTION_DAYS` (default 180; `0` keeps audits). Scanned page text is untrusted content: it is
never executed and the UI renders it only as text.

## Responsible scanning

Only public pages are fetched; authentication, CAPTCHAs and paywalls are not bypassed. The scanner identifies itself with the
configured user agent, requests one page per audit plus robots.txt, a sitemap check and a capped number of link checks, runs at
most `AUDIT_MAX_CONCURRENT` audits at once, and refuses localhost, private ranges, cloud-metadata addresses and unsafe ports (with
connect-time DNS validation against rebinding, including NAT64 addresses judged by the IPv4 they embed).
**Browser rendering**: browser sub-requests are re-checked against the same policy, but unlike plain fetches that check is not
pinned to the connecting IP, so DNS rebinding inside the browser is mitigated, not eliminated. Run production workers in a
network-isolated environment.

## Why a healthy-looking page can still not rank

The audit finds what is wrong with a page. It cannot find what a page is missing compared with the pages that rank: that needs
competitor (SERP) data, backlink data, the AI content review and Search Console, none of which are connected yet. Site audits add
one content check that needs no external data: pages whose body text largely repeats (`near_duplicate_content`, 5-word phrases,
at least 60% shared, pages under 150 words ignored). See `rankingReadiness` in each report. Every report and site summary also carries a to-do list (`improvementOpportunities`, site `opportunities`) built from evidence already collected: it turns a clean score into next steps (near-duplicate pages, thin pages, broken links, pages no other audited page links to, optional markup, a target query, Search Console). It never changes a score; the weakly-linked item reads only the first links on each page of a sample, so treat it as a lead.
