# Noindex check: /project-listing/gurgaon/status/ready-to-move

One GET request on 2026-11-20, sent with a Chrome-like browser user agent. No other requests were made for this note.

URL: https://www.homzrealtor.com/project-listing/gurgaon/status/ready-to-move

## What was seen

| Item | Value |
| --- | --- |
| HTTP status | 200 OK (no redirect) |
| X-Robots-Tag response header | not present |
| Robots meta tag | `<meta name="robots" content="noindex, follow"/>` |
| Canonical | `https://www.homzrealtor.com/project-listing/gurgaon/status/ready-to-move` (self-referencing) |
| Title | Ready to Move Projects in Gurgaon: Prices & RERA |
| Served from | Vercel, cache HIT, Next.js prerendered page (`x-nextjs-prerender: 1`) |

## What it means

The noindex instruction is in the page HTML itself (the robots meta tag), not in an HTTP header. The page asks search engines not to keep it in their index, while still following its links. The canonical points to itself, so it does not point the signal at another page. Because the response was a cached prerendered page, the tag is part of what the site's code generates for this route, not something added per request.

This request does not show why the tag is there. It could be deliberate (for example, filtered listing pages kept out of the index) or a leftover setting; that is a decision for whoever owns the site's code. This note did not check other filter pages, and does not show what Google has actually stored for this URL.

## What to check in Search Console (URL Inspection)

1. Paste the URL into URL Inspection and open the Google-selected view ("Page indexing").
2. Look at "Indexing allowed?". Expected, if Google has seen the current page: "No: 'noindex' detected in 'robots' meta tag".
3. Check "Last crawl" date and whether the crawled page matches this one. Use "Test live URL" to see what Googlebot receives now.
4. If the noindex is unintended, remove the robots meta tag from the route's metadata in the site code, redeploy, then use "Request indexing" after the live test shows it is gone.
5. If it is intended, no action is needed; expect this URL to appear under "Excluded by 'noindex' tag" in the Page indexing report.
