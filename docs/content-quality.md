# Content intelligence: page quality, claims and grounding

Every page RankPilot audits gets a quality score, and every text RankPilot proposes is checked for claims a person must
confirm. The aim is content accurate and specific enough to earn Google's attention: pages that say what only they can
say, with figures a buyer can check, images of their own subject, and answers to what their searchers ask.

## The page quality model (`src/modules/content-intel/engine/quality.ts`)

Deterministic: the same page always gets the same score, and every point lost comes with a finding that names the fix.

| Dimension | Weight | What it measures |
|---|---|---|
| Originality | 20 | Templated wording: after blinding numbers and each page's own names, how much of the page repeats another page of the site (the same idea as HomzRealtor's noun-blinded shingles). Stock phrases that stand in for a fact ("prime location", "world-class amenities"). |
| Specific facts and data | 20 | Figures with units per 100 words (prices, areas, distances, counts), named places and projects, a dated update. |
| Answers what searchers ask | 15 | From the page's own Search Console queries: the share of searchers' words the page answers, and in its title or H1. Neutral when there is no search data. |
| Images | 15 | Content images (logos and icons excluded), descriptive alt text, dimensions set, modern formats, lazy loading, and images reused on most other pages (stock or layout images). |
| Internal links | 10 | Internal links, descriptive anchors, and whether other audited pages link here. |
| Trust | 10 | Author, last update, organization and breadcrumb structured data, sources for figures and registrations; a RERA status claim costs points (HomzRealtor never writes "X is RERA approved"). |
| Structure | 10 | One H1, ordered headings, paragraph and sentence length, depth. |

Grades: excellent ≥ 85, good ≥ 70, fair ≥ 55, weak ≥ 40, poor below.

Where it is used:

- **Plans.** Templated wording, stock phrases, pages without figures (on market pages), reused stock images,
  unsourced figures and RERA status claims become plan recommendations for a person
  (`engine/recommendations.ts`). They are content changes, so they go to the change pack, never into an automatic
  pull request.
- **The loop.** Each cycle scores the pages it audited.
- **The backlog.** URL templates whose pages score weak become `content_quality` items.
- **The UI.** The Page quality card shows the weakest pages, each dimension, and the fixes.
- **API.** `GET /api/v1/quality?host=`, `POST /api/v1/quality/site-audits/:id`, `GET /api/v1/quality/audits/:id`.

## Claims that need a person (`engine/claims.ts`)

Text RankPilot proposes (AI or rules) is never published by the loop while it states any of these, until a person
approves those exact words in the Approvals card:

| Kind | Examples |
|---|---|
| price | "₹1.2 Cr", "45 lakh", "₹12,500/sq ft", "₹35,000 a month", "prices start at 1.5 crore" |
| RERA | a registration number (RC/REP/HARERA/GGM/…, GGM/123/2023/45), or any RERA status ("RERA approved" is never allowed) |
| distance | "2.4 km", "300 m from", "10 minutes from", "5-minute walk", "walking distance", "minutes away" |
| returns | "8% rental yield", "returns of 12%", "assured returns" |
| possession | "possession by Dec 2026", "ready by 2027", "handover in Q3 2027" |
| count | "143 flats", "18 projects", "1,200+ verified listings": figures the site computes, which go stale when frozen in a title (keep the site's live title and add words instead) |

Detection is broad on purpose: a false alarm costs one click; a missed claim can put a wrong price on a page.

## Grounding (`engine/grounding.ts`, `engine/numbers.ts`)

For each claim, the approval shows where the same figure appears on the page (or in its structured data, or the text it
replaces), matched by value, not spelling: "₹1.2 Cr", "1.20 crore" and "Rs 120 lakh" are one price; "2.4 km" and
"2,400 m" one distance. It also flags a dropped qualifier: the page says "approx. 2.4 km" or "from ₹1.2 Cr" and the new
text states the figure flatly. A grounded claim can still be stale, so it still needs the person's approval; grounding
tells them where to look.

## The general query-term check (`seo-improvement-strategist/engine/searchAware.ts`)

It replaces the fixed list of eleven "searcher intent" words. For every page with Search Console data, each word and
two-word phrase of its real queries is weighed by the share of impressions that carry it and by how specific it is on
the site (inverse document frequency over all pages' queries). The page's own subject words are left out, and so is
any word that names a facet (a sector, a BHK count, a budget, a status): a query for Sector 66 on the Sector 65 page,
or for 3 BHK on the sector page, is demand for another page (`docs/new-pages.md`), never a word for this page's title.
The result is the list of searchers' words missing from the title and H1, and whether the page answers them at all.
Automatic text is proposed only for information needs the page states verbatim (pin code, floor plan, metro...); any
other gap becomes a recommendation for a person.
