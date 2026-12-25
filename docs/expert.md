# The expert: a verdict for every page

RankPilot studies every attached website once a day and says for **every** page what it is worth, why, what happens next
and who does it. Nothing is left out silently. The automatic schedule and the closed loop then work through the pages in
that order. Code: `src/modules/expert`. Screen: the start page.

## What a study does

`expert.study` is one job per website. It saves after each stage and goes on where it stopped.

| Stage | What it learns |
|---|---|
| pages | Every address in the sitemap and in Search Console, 90 days of searches per page, what URL Inspection says, and the page itself (at most 400 reads a day) |
| market | Views per day, so a fall of the whole site is seen; Google's announced ranking updates; which search and AI robots `robots.txt` lets in; the visitors' country; clicks from Google's AI answers |
| competitors | The first ten results for the main searches of each kind of page (12 searches a week), and what the pages above ours have that ours lack |
| judge | The verdicts, then the rest of the pages and the verdicts again |

Without Search Console it works from the sitemap and says what is missing.

## The verdicts

| Verdict | Meaning | Who acts |
|---|---|---|
| `improve` | Close to more clicks: shown on the first pages for something people search | RankPilot |
| `click` | Ranks well, but fewer people click than usual at that position | RankPilot |
| `grow` | People search for it, and the page is hard to find | RankPilot |
| `not_in_google` | Google knows the page and does not keep it | RankPilot |
| `merge` | Competes with a stronger page of the site for the same search | RankPilot |
| `answered` | Google answers the search itself; the page is aimed at searches that bring clicks | RankPilot |
| `working` | A change waits in a pull request, or is live and being measured | you, or nobody |
| `fix` | An error, `noindex` or a wrong canonical address | a developer |
| `winning`, `quiet`, `unseen`, `off` | Doing well; no searches yet; not read yet; not meant for Google | nobody |

`gain` is the number of extra clicks a month if the page reached the next realistic position, counted with the click
rates of this website. It is used to order the work. It is an estimate, not a promise.

## What happens with the verdicts

* **Links** from strong related pages to pages Google overlooks go into the open pull request at once, without AI.
* **Drafts** are made for up to 20 pages per run. Each page gets its own brief: its main search, what people ask, and what
  the pages above it have. Figures may only come from the page itself, its address or the business notes.
* **New pages** are written only for what people search and no page is about, and never while Google shows the whole site
  less: more pages do not repair that.
* **One open pull request** collects all of it. Runs stop only while 100 pages wait in it. RankPilot never merges it.
* While the whole site is falling, titles and descriptions stay as they are, so the cause can be seen.

## Results and learning

A change is followed from the pull request to the live page, to the day Google read it, and is then compared with similar
pages after 7, 14 and 28 days. A kind of change that did worse on this website clearly more often than better (from five
clear results on) is not made there again. Pages that got worse are offered for a revert.

## AI search

Google's AI answers use the same index and the same ranking as Search. The study shows their clicks and views, checks that
the robots of ChatGPT, Perplexity, Claude and Bing may read the site, and looks for what makes a page quotable: a direct
answer in the first lines, facts in a table, and something other pages do not say. No special files are needed.

## API

| Call | Answer |
|---|---|
| `GET /api/v1/expert?siteUrl=` | The state of the site, what a person has to do, results of changes |
| `GET /api/v1/expert/pages?siteUrl=&verdict=&who=&search=&page=` | The pages with verdict, reason and next step |
| `POST /api/v1/expert/study` `{ siteUrl }` | Studies the site now |
| `POST /api/v1/expert/check` | Looks at the live pages and asks Google about them now |
