# New pages: demand × supply × coverage

Search Console only shows the pages a site already has. The biggest opportunities on a listings site are often the
pages it does not have: "ready to move flats in Sector 65", "builder floors in Sector 57", "2 BHK flats under 50 lakh".
RankPilot finds them, proves each one, writes it in the site's own conventions, and opens a pull request of data that a
person reviews and merges.

## How a proposal is made (`src/modules/opportunities/engine/newPages.ts`)

1. **Demand.** Every (query, page) row Search Console has for the last 90 days is read into facets by the query parser
   (`src/modules/site-model/engine/queryParser.ts`): transaction, place (sector, corridor, locality), configuration,
   budget, status, property type, furnishing. Brand searches, project searches, other cities, PG and commercial are left
   out. A query with three or more refinements is too narrow for a page of its own; it counts at half weight for each
   two-refinement combination it contains.
2. **Coverage.** The site adapter knows the site's page shapes. A combination the site already serves (and whose URL is
   live: in the sitemap, Search Console or the inventory) is not a new page.
3. **Supply.** The adapter counts the site's live listings for the combination and for the page it narrows (its
   parent), from the site's own public feed.
4. **Guards.** A combination is proposed only when all of these hold:
   - at least 30 impressions of demand (searches for exactly it, plus half of the narrower ones);
   - no page serves exactly it, and the site's filters can express it (two refinements at most);
   - at least 12 live listings (a margin above the site's floor of 8, so it does not fall below the floor next week);
   - at most 80% of its parent's listings (otherwise it is a near-copy that competes with the parent);
   - at most `OPPORTUNITY_MAX_NEW_PAGES` (default 5) proposals per weekly refresh, strongest first.
   Everything turned down is listed with the reason (the "Combinations turned down" list in the UI).
5. **Score.** Estimated extra clicks at an assumed position 8, times supply confidence and distinctiveness. It orders
   proposals; it is not a forecast.

With DataForSEO configured (`SEO_RESEARCH_PROVIDER=dataforseo`), each proposal also shows its monthly search volume.
Synthetic data from the mock provider is never used for a decision.

## What a proposal looks like (HomzRealtor)

The adapter (`src/modules/site-model/adapters/homzrealtor/`) mirrors the site's `lib/listings/facets.ts`: slugs like
`ready-to-move-flats-in-sector-65`, labels like "Ready to Move Flats for Sale in Sector 65, Gurgaon", the site's own
filter keys (`sector`, `possession`, `budget` bands, `propertyType`, `furnishing`) and its parent hub. Every proposal has
an editorial brief (what searchers ask, what the page must answer, the content rules) for a person who wants to add
hand-written text; RankPilot never publishes machine-written prose.

## Publishing (`src/modules/github/services/hubPublishService.ts`)

A hub is data. Accepted proposals go into `lib/rankpilot/hubs.json` in one pull request. The **first** such pull
request also installs a small hook (reviewed once):

| File | Change |
|---|---|
| `lib/rankpilot/hubs.ts` | reads and validates hubs.json; resolves a hub by slug; lists hubs above the floor |
| `lib/rankpilot/HubLinks.tsx` | links a hub to its parent, and the parent down to it (only hubs with live inventory) |
| `lib/listings/facets.ts` | `resolveFacet` falls back to RankPilot hubs (the site's own facets always win) |
| `app/sitemap.ts` | lists RankPilot hubs above the floor, like every other hub |
| `components/PropertyListing/FacetedListingPage.tsx` | a RankPilot hub 404s below the floor |
| `app/{buy,rent}-property/[city]/[slug]/page.tsx` | shows the links under the hub |

Each edit is anchored on one exact line and syntax-checked; if the line has changed, the step is listed in the pull
request for a developer instead of being guessed. RankPilot never merges new pages. After the merge, the hub follows the
site's rules: it renders with the site's template and computed figures, 404s below the floor, and leaves the sitemap
when its inventory drops. To remove a hub, delete its entry from hubs.json.

## Lifecycle

`open` → (a person) `accepted` → `in_review` (pull request open) → `live` (merged; followed daily by
`opportunities.follow`). Dismissed proposals are never proposed again; a proposal whose evidence goes away (fewer
listings, less demand) is marked `resolved`.

## API

| Route | Purpose |
|---|---|
| `GET /api/v1/opportunities?siteUrl=` | the backlog (new pages, technical, indexing, no impressions, weak quality) |
| `POST /api/v1/opportunities/refresh` | refresh now (it also runs weekly) |
| `POST /api/v1/opportunities/:id/decision` | accept (new pages only), dismiss, or reopen |
| `POST /api/v1/opportunities/publish` | publish accepted new pages (`dryRun` defaults to true) |
| `GET /api/v1/opportunities/:id/brief` | the editorial brief (Markdown) |
