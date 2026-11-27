import type { Request, Response } from 'express';
import { config } from '../../../config';
import { auditProviderName } from '../ai/aiAssist';
import { getKnowledgeBase } from '../knowledge';
import { getAudit, getReport, listAudits, serializeAudit, startAudit } from '../services/auditService';

/** Caller identity for the stored audit: the API key is never stored, only that one was used. */
const actor = (req: Request) => (req.header('x-api-key') || req.header('authorization') ? 'api-key' : 'anonymous');

export const create = async (req: Request, res: Response) => {
  const doc = await startAudit(req.body, actor(req));
  res.status(202).json({ ...serializeAudit(doc), statusUrl: `/api/v1/seo-audits/${doc._id}` });
};

export const list = async (req: Request, res: Response) => res.json(await listAudits(req.query as any));

export const get = async (req: Request, res: Response) => res.json(await getAudit(req.params.id!, (req.query as any).includeReport === true));

export const report = async (req: Request, res: Response) => {
  const format = (req.query as any).format as 'json' | 'markdown';
  const r = await getReport(req.params.id!, format);
  if (format === 'markdown') return res.type('text/markdown; charset=utf-8').send(r.markdown);
  return res.json(r.report);
};

/** The stored knowledge base the audits are judged against: versions, rules and their official sources. */
export const knowledgeBase = async (_req: Request, res: Response) => {
  const kb = getKnowledgeBase();
  res.json({
    version: kb.version,
    updatedAt: kb.updatedAt,
    scoringVersion: kb.scoring.version,
    categoryWeights: kb.scoring.seoCategoryWeights,
    ruleCount: kb.rules.length,
    sources: [...kb.sources.values()],
    rules: kb.rules.map((r) => ({ id: r.id, name: r.name, category: r.category, severity: r.severity, ruleType: r.ruleType, validationType: r.validationType, enabled: r.enabled, scoring: r.scoring, source: { id: r.sourceId, title: kb.sources.get(r.sourceId)?.title, url: kb.sources.get(r.sourceId)?.url, section: r.sourceSection }, googleSays: r.googleSays, limitations: r.limitations ?? null, lastVerifiedAt: r.lastVerifiedAt })),
  });
};

/** Which AI provider the optional AI-assisted checks would use (no secrets). */
export const providers = async (_req: Request, res: Response) => {
  const name = auditProviderName();
  const a = config.audit;
  const model = name === 'openai' ? (a.openaiModel ?? config.content.openai.model) : name === 'anthropic' ? (a.anthropicModel ?? config.content.anthropic.model) : 'mock-1';
  const configured = name === 'mock' || (name === 'openai' ? !!(config.content.openai.apiKey && model) : !!(config.content.anthropic.apiKey && model));
  res.json({ aiAssist: { provider: name, model: model ?? null, configured, synthetic: name === 'mock', note: 'AI-assisted checks run only when a request sets options.aiAssist. The mock provider output is never used as evidence.' }, pageSpeed: { enabledByDefault: a.psiEnabled, apiKeyConfigured: !!a.psiApiKey }, linkCheck: { enabledByDefault: a.linkCheckEnabled, maxLinks: a.linkCheckMax } });
};

// ---------------------------------------------------------------- site-sample audits
import { getSiteAudit, listSiteAudits, startSiteAudit } from '../services/siteAuditService';

export const createSite = async (req: Request, res: Response) => {
  const doc = await startSiteAudit(req.body, actor(req));
  res.status(202).json({ id: String(doc._id), status: doc.status, mode: doc.mode, startUrl: doc.startUrl, pagesRequested: doc.pagesRequested, statusUrl: `/api/v1/seo-audits/site/${doc._id}` });
};
export const getSite = async (req: Request, res: Response) => res.json(await getSiteAudit(req.params.id!));
export const listSites = async (req: Request, res: Response) => res.json(await listSiteAudits(req.query as any));
