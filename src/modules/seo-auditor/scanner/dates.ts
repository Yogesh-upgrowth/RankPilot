/** Patterns for finding an article's publication / modification date in meta tags and visible text. */

/** Meta tag names (property, name or itemprop) that carry a date. The value, not the exact spelling, is what matters. */
export const DATE_META = /^(og:)?(article:)?(published_time|modified_time|publish_date|publication_date|published|pubdate|date|created|dc\.date(\.issued|\.created|\.modified)?|datepublished|datemodified|last-modified|updated_time)$/i;

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

/** "25 March 2014", "March 25, 2014" or "2014-03-25". */
const DATE_PATTERN = String.raw`(?:\d{1,2}\s+${MONTH}\.?,?\s+(?:19|20)\d{2}|${MONTH}\.?\s+\d{1,2},?\s+(?:19|20)\d{2}|(?:19|20)\d{2}-\d{2}-\d{2})`;

/** A date anywhere in a string (used only on date-like elements and the top of the main content). */
export const VISIBLE_DATE = new RegExp(String.raw`\b${DATE_PATTERN}\b`, 'i');

/**
 * A date introduced by a label: "Last updated 2025-12-10", "Published on March 3, 2021". With a label the date is the article
 * date wherever it sits on the page, unlike a bare date, which could be a historical mention in the body text.
 */
export const LABELLED_DATE = new RegExp(
  String.raw`\b(last\s+updated|last\s+modified|last\s+reviewed|updated(?:\s+on)?|published(?:\s+on)?|posted(?:\s+on)?|first\s+published)\s*[:\-–]?\s*(${DATE_PATTERN})`,
  'i',
);
