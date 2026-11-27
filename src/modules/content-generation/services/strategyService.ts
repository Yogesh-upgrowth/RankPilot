import { config } from '../../../config';
import { AppError, NotFoundError } from '../../../shared/errors';
import { ContentStrategy } from '../models';
import { buildStrategyPrompt } from '../prompts/planning';
import { getProvider } from '../providers/factory';
import { strategyNarrativeSchema, STRATEGY_SHAPE } from '../schemas';
import { STRATEGY_SCORING_VERSION, type ContentType, type StrategyTopic } from '../types';
import { sanitizeText } from '../utils/text';
import { loadBrandVoice, mappingsByPage, mustProject, mustResearch, oid, pageInventory } from './context';
import { createJob, dispatchJob, makeCtx, type JobCtx } from './jobs';
import { generate } from './llm';
import { selectTopics } from './topicSelection';

export const serStrategy = (s: any) => ({
  strategyId: String(s._id),
  projectId: String(s.projectId),
  researchId: String(s.researchId),
  status: s.status,
  summary: s.summary,
  topics: s.topics,
  existingPageUpdates: s.existingPageUpdates,
  newPages: s.newPages,
  refreshOpportunities: s.refreshOpportunities,
  limitations: s.limitations,
  scoringVersion: s.scoringVersion,
  brandVoiceId: s.brandVoiceId ? String(s.brandVoiceId) : null,
  generatedBy: { provider: s.provider, model: s.model, synthetic: !!s.synthetic },
  usage: s.usage,
  error: s.error,
  createdAt: s.createdAt,
  updatedAt: s.updatedAt,
  generatedAt: s.generatedAt,
});

export async function createStrategy(body: { projectId: string; researchId: string; maxTopics: number; contentTypes?: ContentType[]; targetAudience?: string | null; brandVoiceId?: string | null }, actor = 'api') {
  await mustProject(body.projectId);
  await mustResearch(body.projectId, body.researchId);
  await loadBrandVoice(body.projectId, body.brandVoiceId);
  const maxTopics = Math.min(body.maxTopics, config.content.maxStrategyTopics);
  const input = { maxTopics, contentTypes: body.contentTypes ?? [], targetAudience: body.targetAudience ?? null };
  const provider = getProvider();
  const strategy = await ContentStrategy.create({
    projectId: oid(body.projectId),
    researchId: oid(body.researchId),
    brandVoiceId: body.brandVoiceId ? oid(body.brandVoiceId) : null,
    input,
    paramsHash: 'pending',
    status: 'generating',
  });
  const { job, deduplicated } = await createJob({
    projectId: body.projectId,
    researchId: body.researchId,
    type: 'strategy',
    input,
    refs: { strategyId: String(strategy._id) },
    actor,
    keyParts: [body.researchId, JSON.stringify(input), body.brandVoiceId ?? null],
    provider: { name: provider.name, model: provider.model, synthetic: provider.synthetic },
  }).catch(async (err) => {
    await ContentStrategy.deleteOne({ _id: strategy._id });
    throw err;
  });
  if (deduplicated) {
    // An identical request is already running: reuse it instead of creating a second strategy document.
    await ContentStrategy.deleteOne({ _id: strategy._id });
    return { strategy: serStrategy((await ContentStrategy.findById(job.refs.strategyId).lean()) as any), job, deduplicated: true };
  }
  await dispatchJob(String(job._id));
  return { strategy: serStrategy(strategy.toObject()), job, deduplicated: false };
}

export async function getStrategy(strategyId: string, projectId?: string) {
  const s: any = await ContentStrategy.findOne({ _id: strategyId, ...(projectId ? { projectId: oid(projectId) } : {}) }).lean();
  if (!s) throw new NotFoundError('Strategy');
  return serStrategy(s);
}

export async function patchStrategy(strategyId: string, patch: { summary?: string; archive?: boolean; topics?: { id: string; remove?: boolean; title?: string; angle?: string; rationale?: string; targetAudience?: string | null; contentType?: ContentType; sequence?: number }[] }) {
  const s: any = await ContentStrategy.findById(strategyId).lean();
  if (!s) throw new NotFoundError('Strategy');
  if (s.status === 'generating') throw new AppError(409, 'STRATEGY_BUSY', 'The strategy is still being generated');
  if (s.status === 'archived') throw new AppError(409, 'STRATEGY_ARCHIVED', 'Archived strategies cannot be edited');
  let topics: StrategyTopic[] = s.topics ?? [];
  const unknown = (patch.topics ?? []).filter((e) => !topics.some((t) => t.id === e.id)).map((e) => e.id);
  if (unknown.length) throw new AppError(404, 'TOPIC_NOT_FOUND', `Unknown topic id(s): ${unknown.join(', ')}`);
  for (const e of patch.topics ?? []) {
    if (e.remove) {
      topics = topics.filter((t) => t.id !== e.id);
      continue;
    }
    topics = topics.map((t) =>
      t.id !== e.id
        ? t
        : {
            ...t,
            title: e.title !== undefined ? sanitizeText(e.title) : t.title,
            angle: e.angle !== undefined ? sanitizeText(e.angle) : t.angle,
            rationale: e.rationale !== undefined ? sanitizeText(e.rationale) : t.rationale,
            targetAudience: e.targetAudience !== undefined ? e.targetAudience : t.targetAudience,
            contentType: e.contentType ?? t.contentType,
            sequence: e.sequence ?? t.sequence,
          },
    );
  }
  topics = [...topics].sort((a, b) => a.sequence - b.sequence).map((t, i) => ({ ...t, sequence: i + 1 }));
  const $set: Record<string, unknown> = { topics, updatedAt: new Date(), existingPageUpdates: topics.filter((t) => t.action === 'update_existing').map((t) => ({ topicId: t.id, pageId: t.existingPageId, url: t.existingPageUrl, keyword: t.keyword })), newPages: topics.filter((t) => t.action === 'create_new').map((t) => ({ topicId: t.id, keyword: t.keyword, contentType: t.contentType, title: t.title })) };
  if (patch.summary !== undefined) $set.summary = sanitizeText(patch.summary);
  if (patch.archive) $set.status = 'archived';
  await ContentStrategy.updateOne({ _id: strategyId }, { $set });
  return getStrategy(strategyId);
}

// ---------------------------------------------------------------- job execution
export async function runStrategyJob(ctx: JobCtx) {
  const { job, tracker } = ctx;
  const strategyId = String(job.refs.strategyId);
  const strategy: any = await ContentStrategy.findById(strategyId).lean();
  if (!strategy) throw new NotFoundError('Strategy');
  const projectId = String(strategy.projectId);

  await ctx.step('load_research', 'running');
  const research = await mustResearch(projectId, String(strategy.researchId));
  const [inventory, mappings, voice] = await Promise.all([pageInventory(projectId), mappingsByPage(research._id), loadBrandVoice(projectId, strategy.brandVoiceId ? String(strategy.brandVoiceId) : null)]);
  await ctx.step('load_research', 'completed', `${inventory.length} crawled pages, ${mappings.size} page mappings`);
  await ctx.progress(15);
  await ctx.checkCancel();

  await ctx.step('select_topics', 'running');
  const sel = await selectTopics({ research, inventory, mappings, maxTopics: strategy.input?.maxTopics ?? 10, contentTypes: strategy.input?.contentTypes });
  await ctx.step('select_topics', 'completed', `${sel.topics.length} topic(s) selected and scored (${STRATEGY_SCORING_VERSION})`);
  await ctx.progress(45);
  await ctx.checkCancel();

  // Narrative (titles, angles, rationale) is the only AI step. If it fails the deterministic strategy is still saved.
  const audience: string | null = strategy.input?.targetAudience ?? voice?.targetAudience ?? null;
  const limitations = [...sel.limitations];
  let summary = `${sel.topics.length} topic(s) prioritised from research ${String(research._id)} using the deterministic ${STRATEGY_SCORING_VERSION} model.`;
  const narrative = new Map<string, { title: string; angle: string; targetAudience: string | null | undefined; rationale: string }>();
  if (sel.topics.length > 0) {
    await ctx.step('narrative', 'running');
    try {
      const built = buildStrategyPrompt({
        site: { domain: research.targetDomain, businessDescription: research.businessDescription ?? null, industry: research.industry ?? null },
        audience,
        topics: sel.topics.map((t) => ({ topicId: t.id, keyword: t.keyword, action: t.action, contentType: t.contentType, intent: t.searchIntent, priorityScore: t.priority.score, tier: t.priority.tier, secondary: t.secondaryKeywords, existingPageUrl: t.existingPageUrl, reason: t.evidence[0]?.detail ?? t.priority.explanation })),
        voice,
      });
      const res = await generate(tracker, { task: 'strategy', system: built.system, prompt: built.prompt, schema: strategyNarrativeSchema, shape: STRATEGY_SHAPE, context: built.context, cacheable: true });
      summary = sanitizeText(res.data.summary);
      for (const n of res.data.topics) narrative.set(n.topicId, { title: sanitizeText(n.title), angle: sanitizeText(n.angle), targetAudience: n.targetAudience ? sanitizeText(n.targetAudience) : null, rationale: sanitizeText(n.rationale) });
      await ctx.step('narrative', 'completed', `${narrative.size}/${sel.topics.length} topics narrated`);
    } catch (err) {
      const msg = (err as Error).message;
      limitations.push(`AI narrative failed, deterministic text used instead: ${msg}`);
      await ctx.step('narrative', 'failed', null, msg);
      await ctx.markPartial();
    }
  } else {
    await ctx.step('narrative', 'skipped', 'no topics selected');
  }
  await ctx.progress(85);

  const topics: StrategyTopic[] = sel.topics.map((t) => {
    const n = narrative.get(t.id);
    return {
      ...t,
      title: n?.title || `${t.keyword.charAt(0).toUpperCase()}${t.keyword.slice(1)}`,
      angle: n?.angle || `Serve the ${t.searchIntent} intent behind "${t.keyword}".`,
      targetAudience: n?.targetAudience ?? audience,
      rationale: n?.rationale || t.priority.explanation,
    };
  });
  if (research.providers && Object.values(research.providers).some((v) => v === 'mock')) limitations.push('Underlying research used mock data: metrics and priorities are synthetic.');
  if (getProvider().synthetic) limitations.push('Narrative text was produced by the mock AI provider (synthetic).');

  await ContentStrategy.updateOne(
    { _id: strategyId },
    {
      $set: {
        status: 'strategy_generated',
        summary,
        topics,
        existingPageUpdates: topics.filter((t) => t.action === 'update_existing').map((t) => ({ topicId: t.id, pageId: t.existingPageId, url: t.existingPageUrl, keyword: t.keyword })),
        newPages: topics.filter((t) => t.action === 'create_new').map((t) => ({ topicId: t.id, keyword: t.keyword, contentType: t.contentType, title: t.title })),
        refreshOpportunities: sel.refreshOpportunities,
        limitations,
        scoringVersion: STRATEGY_SCORING_VERSION,
        provider: tracker.provider,
        model: tracker.model,
        synthetic: tracker.synthetic || getProvider().synthetic,
        usage: tracker.usage,
        generatedAt: new Date(),
        updatedAt: new Date(),
        error: null,
      },
    },
  );
  await ctx.progress(100);
}

export const failStrategy = (strategyId: string, message: string, usage?: unknown) => ContentStrategy.updateOne({ _id: strategyId }, { $set: { status: 'failed', error: message, updatedAt: new Date(), ...(usage ? { usage } : {}) } });
export { makeCtx };
