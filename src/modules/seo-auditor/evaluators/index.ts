import type { AuditInput, KnowledgeBase, Outcome, ScanEvidence } from '../types';
import { significantTerms, type EvalContext } from './context';
import { content, links } from './contentAndLinks';
import { intent, onPage } from './onPage';
import { aio, spam, structuredData } from './structuredAioSpam';
import { technical } from './technical';
import { googleDocs } from './googleDocs';

type Evaluator = (ctx: EvalContext) => Outcome;

/**
 * Deterministic evaluators, one per automated rule id. Rules whose validationType is ai_assisted, external_data (other
 * than those listed here) or manual get their outcome from the engine or the AI module, never from here.
 */
export const EVALUATORS: Record<string, Evaluator> = { ...technical, ...onPage, ...intent, ...content, ...links, ...structuredData, ...aio, ...spam, ...googleDocs };

export function buildContext(input: AuditInput, scan: ScanEvidence, kb: KnowledgeBase): EvalContext {
  const page = scan.page;
  const article = page.content.article;
  const mainText = article.text || page.content.page.paragraphs.join('\n');
  const keyword = input.targetKeyword?.trim();
  const visibleText = [
    page.seo.title ?? '',
    ...page.headings.items.map((h) => h.text),
    ...page.content.page.paragraphs,
    ...page.content.page.lists.flatMap((l) => l.items),
    mainText,
    ...page.links.items.map((l) => l.anchorText),
    ...page.images.map((i) => i.alt ?? ''),
  ].join('\n');
  return {
    input,
    scan,
    kb,
    th: kb.scoring.thresholds,
    title: page.seo.title,
    metaDescription: page.seo.metaDescription,
    h1s: page.headings.items.filter((h) => h.level === 1 && h.text.trim()).map((h) => h.text.trim()),
    mainText,
    mainWords: article.wordCount,
    paragraphs: article.paragraphs,
    visibleText,
    keywordTerms: keyword ? significantTerms(keyword) : null,
  };
}
