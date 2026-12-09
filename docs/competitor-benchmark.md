# Competitor analysis: who ranks for the page's search, and what they have that it doesn't

`src/modules/competitor-benchmark` runs between Agent 1 (audit) and Agent 2 (plan) on `/analyze`. For each audited page
(or each page of a site sample) it:

1. chooses the page's **search keyword**;
2. looks up Google's top results in the chosen **market** (India, English by default), through the free search services
   (Serper, SerpAPI or your own SearXNG) or DataForSEO;
3. takes the **top 5 organic results**, leaving out the user's own site, and adds up to 5 **competitor URLs the user
   pasted** ("added by you");
4. **reads** those pages (and the user's page, with the same reader, so the comparison is like for like);
5. **compares** their sections, questions, markup, tables, images, length, title and H1 with the page;
6. hands the differences to **Agent 2**, which turns them into recommendations that name the competitor pages they rest on.

```
URL + keyword (auto, editable) + page type + market + competitor URLs (optional)
  → Agent 1 audit (receives the keyword and page type, so the search-intent checks run)
  → competitor analysis (POST /api/v1/competitor-benchmarks)
  → Agent 2 plan (POST /api/v1/seo-improvement-plans with competitorBenchmarkId)
```

A failed or skipped comparison never stops the plan: Agent 2 runs without it and the plan says why.

## Choosing the keyword

In this order (`engine/keyword.ts`):

1. the keyword typed on the form (or `keyword` / `keywords[]` in the API);
2. the keyword given to the audit (`targetKeyword`);
3. the page's top **Search Console** query by impressions in the latest snapshot that covers the page (branded and
   one-word queries are skipped);
4. the page **title** without the brand segment (" | Brand", " - Brand");
5. the **H1**.

The form fills the keyword in when the URL field is left (`POST /competitor-benchmarks/keyword-suggestion`) and says
where it came from; the user can change it. A site sample chooses one keyword per page (Search Console first, then the
title) and shows them in the results.

## Google results

Where they come from (`services/serpSource.ts`, `COMPETITOR_SERP_PROVIDER=auto`):

1. **DataForSEO**, if `SEO_RESEARCH_PROVIDER=dataforseo` (someone decided to pay for it);
2. otherwise the **free search chain** of `docs/free-stack.md` (`SERP_CHAIN`: Serper, then SerpAPI, then your own
   SearXNG). A service that is out of searches or failing rests and the next one answers. **Brave Search is never used
   here**: it is its own index, not Google's;
3. otherwise **DataForSEO** if `DATAFORSEO_USERNAME`/`DATAFORSEO_PASSWORD` are set. On the free stack that login is
   there for its one-time keyword-volume credit, which is why the free chain comes first.

`COMPETITOR_SERP_PROVIDER=free` or `dataforseo` forces one; `off` compares pasted URLs only. The service that answered
is stored with each page (`serp.provider`) and named in the comparison card, the plan's notes, the markdown report and
each recommendation's `evidence.competitors.source`.

* Organic results, depth 10, for the market's country (or `COMPETITOR_LOCATION`) and language.
* Responses are cached for 7 days (`MongoCacheStore`), so analysing the same keyword again costs nothing; the free
  chain's cache is shared with research runs. Every request is counted with the run (`usage`): the free services cost
  nothing, DataForSEO's cost is what it reports (or `DATAFORSEO_USD_PER_REQUEST`).
* Free quota used: one search per analysed page (a site sample: one per page, at most `COMPETITOR_MAX_PAGES`, 10).
  Serper gives 2,500 searches once and SerpAPI 250 a month (`docs/free-stack.md`).
* A stored copy of a search that came from another engine (a research run on Brave) is refused, not compared.
* The page's own position is recorded when it is in the results. When another page of the same site ranks instead,
  that is said too ("your site ranks 4th with another page").
* **Mock data is never used here.** With no search service set up the step compares only the pasted URLs, and says
  so; with neither a service nor pasted URLs it is skipped with a note.
* `npm run check:dataforseo -- "2 bhk flats in baner pune"` makes one live DataForSEO call through the same adapter
  and prints the parsed results.

Keys: `SERPER_API_KEY` / `SERPAPI_API_KEY` as in `docs/free-stack.md`; DataForSEO (optional) through
`npm run setup:vercel`, which checks the login first. The System status card lists this as setup item K and names the
service in use.

## Reading competitor pages

* One plain fetch per page through the same SSRF guard as the audit (`validateAuditUrl`, `safeFetch`), with an honest
  user agent and **robots.txt respected**. No browser user agent, no evasion.
* A page that answers 401, 403, 429 or a challenge page is marked **"refused automated reading"** and compared only on
  its Google title and snippet, never structurally. Large Indian portals often do this; the results say which pages
  could not be read, and they are left out of every count.
* Optional paid fallback: `COMPETITOR_USE_FIRECRAWL=true` with `ENABLE_FIRECRAWL_FALLBACK=true` and `FIRECRAWL_API_KEY`.
* **Only headings, counts and markup types are stored, never competitor body text.** Successful reads are cached for
  `COMPETITOR_PAGE_CACHE_HOURS` (72) so a re-run does not fetch them again.
* Pages are read three at a time with a time budget per page (`COMPETITOR_PAGE_BUDGET_MS`). Long runs hand over to a
  continuation like audits do, so they survive serverless time limits.

## The comparison (`engine/compare.ts`)

Pure and deterministic. Only pages that were actually read count, and every finding states its denominator
("3 of 4 pages read"). "#1" means the best-ranked Google result that was read.

| Finding | When it is reported |
|---|---|
| Missing subject | Most pages read (at least 2), or #1 and one other, have a heading on a subject this page's headings and text do not cover. The competitors' own headings are quoted. Headings that are boilerplate or repeated listing cards are ignored. |
| Questions and answers | Most pages read have an FAQ section, FAQPage markup or several question headings; this page has none. |
| People also ask | Questions Google shows for the search that this page does not answer. |
| Markup | A schema.org type most pages read use and this page does not (per page type; FAQPage and HowTo only as weak findings, because Google no longer shows them as rich results for most sites). |
| Depth | This page has less than half the median main-content length, and no missing subject explains the gap. Length is reported as a fact, never as advice to "write more". |
| Table, images | Most pages read have a data table, or many more content images. |
| Title, H1 | The keyword's words are in most competitor titles or H1s but not in this page's. |
| Items | Category pages: the number of listings declared in ItemList markup. |
| Format | Google mostly shows another kind of page (listings vs articles). |

Strength: **strong** = most pages read, #1 among them; **moderate** = most pages, or #1 and one other; **weak** = fewer.
Defaults (all configurable): majority 60%, at least 2 pages, depth ratio 0.5.

## How Agent 2 uses it

* Each finding becomes one recommendation (`engine/competitors.ts`) with `evidence.competitors`: the keyword, market,
  date, the page's own position, coverage, and each competitor page with its position and what was seen on it.
  `evidence.quotes` stays reserved for text from the user's own page.
* Priority comes from the strength: strong = high, moderate = medium, weak = low, one level lower when the page already
  ranks in the top 3 or fewer than 3 competitor pages were read. The reason is given in words.
* A finding that an existing recommendation already covers (the audit's title rewrite, a missing H1, the same markup)
  is attached to it as evidence instead of being repeated.
* The quality gate (`finalize`) keeps competitor evidence only for pages the analysis really compared.
* With **Use AI**, a second prompt (`ai/competitorGapsAi.ts`) compares the page with the competitor outlines (sent as
  C1..C5, without URLs or names). Each proposal must copy a heading of a competitor it cites; anything else is dropped,
  as is anything that names a website or states a statistic. AI items are never rated above medium.
* The diagnosis uses the results: the intent from what Google shows, the page's position, and what was not assessed.
* Plan reuse is keyed on the competitor analysis: a plan made without one is never returned for a request with one.

Every recommendation says that whether it changes rankings cannot be known in advance, and asks for the site's own
words: competitor text is never copied.

## API

```bash
curl localhost:3000/api/v1/competitor-benchmarks/providers
curl -X POST localhost:3000/api/v1/competitor-benchmarks/keyword-suggestion -H 'content-type: application/json' -d '{"url":"https://example.com/flats-in-baner"}'
curl -X POST localhost:3000/api/v1/competitor-benchmarks -H 'content-type: application/json' \
  -d '{"auditId":"<audit id>","keyword":"2 bhk flats in baner","competitorUrls":["https://competitor.example/baner"],"market":{"country":"IN","language":"en"}}'
curl localhost:3000/api/v1/competitor-benchmarks/<id>
curl -X POST localhost:3000/api/v1/seo-improvement-plans -H 'content-type: application/json' -d '{"auditId":"<audit id>","competitorBenchmarkId":"<id>"}'
```

`POST` answers 202 (started) or 200 (an identical run finished within `COMPETITOR_REUSE_HOURS`; send `refresh: true`
to run again). Exactly one of `auditId` or `siteAuditId`; pasted URLs only for a single page. The plan answers 400
`BENCHMARK_MISMATCH` for an analysis of another audit and 409 `BENCHMARK_NOT_READY` while it runs.

Stored in `competitor_benchmarks` (contract version `1.0`, `types/index.ts`), with a TTL.

## Limitations

* Rankings were checked once, for the country (or `COMPETITOR_LOCATION`) as a whole. Google's results vary by city,
  device and day.
* Only the top 10 are parsed and only the top 5 (plus pasted URLs) are read.
* Pages that refuse automated reading, need JavaScript to show their content, or are disallowed by robots.txt are not
  compared structurally.
* Backlinks and site authority are not measured; they also decide rankings.
* Competitor presence is a signal, not proof of why a page ranks.
* Autopilot and the weekly closed loop do not run the competitor step yet.
