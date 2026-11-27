import { AppError, NotFoundError, ValidationError } from '../../../shared/errors';
import { ContentBrief, ContentStrategy } from '../models';
import { buildBriefPrompt, buildOutlinePrompt } from '../prompts/planning';
import { getProvider } from '../providers/factory';
import { BRIEF_SHAPE, briefBodySchema, OUTLINE_SECTION_SHAPE, OUTLINE_SHAPE, outlineSchema, outlineSectionSchema } from '../schemas';
import { getTemplate } from '../templates';
import { BRIEF_TRANSITIONS, type BriefStatus, type ContentOutline, type ContentType, type OutlineSection, type SearchIntent, type StrategyTopic } from '../types';
import { deepSanitize, sanitizeText, slugify, uniq } from '../utils/text';
import { buildResearchContext, loadBrandVoice, loadPageContext, mappingsByPage, mustProject, mustResearch, oid, pageInventory } from './context';
import { suggestInternalLinks } from './internalLinking';
import { createJob, dispatchJob, type JobCtx } from './jobs';
import { generate } from './llm';

export const serBrief = (b: any) => ({
  briefId: String(b._id),
  projectId: String(b.projectId),
  researchId: String(b.researchId),
  strategyId: b.strategyId ? String(b.strategyId) : null,
  topicId: b.topicId ?? null,
  status: b.status as BriefStatus,
  contentType: b.contentType as ContentType,
  topic: b.topic,
  primaryKeyword: b.primaryKeyword,
  secondaryKeywords: b.secondaryKeywords,
  searchIntent: b.searchIntent as SearchIntent,
  targetAudience: b.targetAudience,
  target: b.target,
  competitorUrls: b.competitorUrls,
  brandVoiceId: b.brandVoiceId ? String(b.brandVoiceId) : null,
  existingPageId: b.existingPageId ? String(b.existingPageId) : null,
  facts: b.facts,
  note: b.note,
  brief: b.brief,
  keywordData: b.keywordData,
  internalLinks: b.internalLinks,
  relatedQuestions: b.relatedQuestions,
  dataNotes: b.dataNotes,
  outline: b.outline,
  outlineStatus: b.outlineStatus,
  revisionNotes: b.revisionNotes,
  approvedAt: b.approvedAt,
  approvedBy: b.approvedBy,
  generatedBy: { provider: b.provider, model: b.model, synthetic: !!b.synthetic },
  usage: b.usage,
  error: b.error,
  createdAt: b.createdAt,
  updatedAt: b.updatedAt,
});

const cleanFacts = (facts: string[] = []) => uniq(facts.map((f) => sanitizeText(f).slice(0, 500)).filter(Boolean)).slice(0, 60);

export async function mustBrief(briefId: string, projectId?: string) {
  const b: any = await ContentBrief.findOne({ _id: briefId, ...(projectId ? { projectId: oid(projectId) } : {}) }).lean();
  if (!b) throw new NotFoundError('Brief');
  return b;
}

export function assertBriefTransition(from: BriefStatus, to: BriefStatus) {
  if (!BRIEF_TRANSITIONS[from]?.includes(to)) throw new AppError(409, 'INVALID_STATUS_TRANSITION', `A brief cannot move from "${from}" to "${to}"`, { from, to, allowed: BRIEF_TRANSITIONS[from] });
}

const assignIds = (sections: any[]): OutlineSection[] => {
  const used = new Set(sections.map((s) => s.id).filter(Boolean));
  let n = 0;
  return sections.map((s) => {
    let id = s.id as string | undefined;
    if (!id) {
      do n += 1;
      while (used.has(`s${n}`));
      id = `s${n}`;
      used.add(id);
    }
    return { id, heading: s.heading, level: s.level, keyPoints: s.keyPoints ?? [], questionsToAnswer: s.questionsToAnswer ?? [], examples: s.examples ?? [], internalLinkOpportunities: s.internalLinkOpportunities ?? [], role: s.role ?? null };
  });
};

// ---------------------------------------------------------------- create
export interface CreateBriefInput {
  projectId: string;
  researchId: string;
  strategyId?: string | null;
  topicId?: string | null;
  contentType?: ContentType;
  primaryKeyword?: string;
  secondaryKeywords?: string[];
  searchIntent?: SearchIntent;
  targetAudience?: string | null;
  targetCountry?: string;
  language?: string;
  competitorUrls?: string[];
  brandVoiceId?: string | null;
  existingPageId?: string | null;
  facts?: string[];
  note?: string | null;
}

export async function createBrief(input: CreateBriefInput, actor = 'api') {
  await mustProject(input.projectId);
  const research = await mustResearch(input.projectId, input.researchId);
  let topic: StrategyTopic | null = null;
  if (input.strategyId) {
    const s: any = await ContentStrategy.findOne({ _id: input.strategyId, projectId: oid(input.projectId), researchId: oid(input.researchId) }).lean();
    if (!s) throw new NotFoundError('Strategy');
    if (input.topicId) {
      topic = (s.topics as StrategyTopic[]).find((t) => t.id === input.topicId) ?? null;
      if (!topic) throw new NotFoundError('Strategy topic');
    }
  }
  const primaryKeyword = (input.primaryKeyword ?? topic?.keyword ?? '').trim();
  if (!primaryKeyword) throw new ValidationError('primaryKeyword is required (or pass strategyId + topicId)');
  const searchIntent = (input.searchIntent ?? topic?.searchIntent ?? 'uncertain') as SearchIntent;
  const contentType = input.contentType ?? topic?.contentType;
  if (!contentType) throw new ValidationError('contentType is required (or pass strategyId + topicId)');
  const template = getTemplate(contentType);
  const facts = cleanFacts(input.facts);
  if (template.requiresFacts && facts.length === 0) {
    throw new ValidationError(`A ${template.label.toLowerCase()} needs "facts" (${contentType === 'product_page' ? 'product details and specifications' : 'the real details to report'}). They are the only source for specifics because nothing is invented.`, { field: 'facts' });
  }
  const existingPageId = input.existingPageId ?? topic?.existingPageId ?? null;
  if (existingPageId) await loadPageContext(input.projectId, existingPageId); // validates it is a crawled page of this project
  const voice = await loadBrandVoice(input.projectId, input.brandVoiceId);
  const provider = getProvider();

  const doc = await ContentBrief.create({
    projectId: oid(input.projectId),
    researchId: oid(input.researchId),
    strategyId: input.strategyId ? oid(input.strategyId) : null,
    topicId: input.topicId ?? null,
    contentType,
    topic: sanitizeText(topic?.title ?? primaryKeyword),
    primaryKeyword,
    secondaryKeywords: uniq((input.secondaryKeywords?.length ? input.secondaryKeywords : (topic?.secondaryKeywords ?? [])).map((s) => s.trim()).filter(Boolean)),
    searchIntent,
    targetAudience: input.targetAudience ?? topic?.targetAudience ?? voice?.targetAudience ?? null,
    target: { country: (input.targetCountry ?? research.target?.country ?? 'US').toUpperCase(), language: (input.language ?? research.target?.language ?? 'en').toLowerCase() },
    competitorUrls: input.competitorUrls ?? [],
    brandVoiceId: input.brandVoiceId ? oid(input.brandVoiceId) : null,
    existingPageId: existingPageId ? oid(existingPageId) : null,
    facts,
    note: input.note ? sanitizeText(input.note) : null,
    status: 'generating',
    paramsHash: 'pending',
  });
  const { job, deduplicated } = await createJob({
    projectId: input.projectId,
    researchId: input.researchId,
    type: 'brief',
    refs: { briefId: String(doc._id) },
    actor,
    keyParts: [input.researchId, primaryKeyword.toLowerCase(), contentType, existingPageId, input.brandVoiceId ?? null, JSON.stringify(facts), input.targetAudience ?? null],
    provider: { name: provider.name, model: provider.model, synthetic: provider.synthetic },
  }).catch(async (err) => {
    await ContentBrief.deleteOne({ _id: doc._id });
    throw err;
  });
  if (deduplicated) {
    await ContentBrief.deleteOne({ _id: doc._id });
    return { brief: serBrief(await mustBrief(String(job.refs.briefId))), job, deduplicated: true };
  }
  await dispatchJob(String(job._id));
  return { brief: serBrief(doc.toObject()), job, deduplicated: false };
}

// ---------------------------------------------------------------- job: brief
export async function runBriefJob(ctx: JobCtx) {
  const { job, tracker } = ctx;
  const brief = await mustBrief(String(job.refs.briefId));
  const projectId = String(brief.projectId);
  await ctx.step('load_context', 'running');
  const research = await mustResearch(projectId, String(brief.researchId));
  const [voice, inventory, mappings, page] = await Promise.all([
    loadBrandVoice(projectId, brief.brandVoiceId ? String(brief.brandVoiceId) : null),
    pageInventory(projectId),
    mappingsByPage(research._id),
    brief.existingPageId ? loadPageContext(projectId, String(brief.existingPageId)) : Promise.resolve(null),
  ]);
  const rc = await buildResearchContext({ research, primaryKeyword: brief.primaryKeyword, secondaryKeywords: brief.secondaryKeywords, searchIntent: brief.searchIntent, competitorUrls: brief.competitorUrls });
  // The brief's (possibly user-edited) intent wins over the research classification when it is explicit.
  if (brief.searchIntent !== 'uncertain') rc.context.primary.intent = brief.searchIntent as SearchIntent;
  const links = suggestInternalLinks({
    inventory,
    keywords: [brief.primaryKeyword, ...brief.secondaryKeywords.slice(0, 3)],
    source: page ? { id: page.pageId, url: page.url } : null,
    excludeUrls: page ? new Set([page.url.toLowerCase()]) : undefined,
    mappings,
    limit: 5,
  });
  await ctx.step('load_context', 'completed', `${rc.context.competitors.length} competitor source(s), ${rc.context.relatedQuestions.length} related question(s), ${links.length} verified internal link(s)`);
  await ctx.progress(30);
  await ctx.checkCancel();

  await ctx.step('generate_brief', 'running');
  const built = buildBriefPrompt({ contentType: brief.contentType, research: rc.context, audience: brief.targetAudience, page, links, facts: brief.facts, voice, note: brief.revisionNotes ?? brief.note });
  const res = await generate(tracker, { task: 'brief', system: built.system, prompt: built.prompt, schema: briefBodySchema, shape: BRIEF_SHAPE, context: built.context, cacheable: true, bypassCache: !!brief.revisionNotes });
  const body = deepSanitize(res.data);
  body.slug = slugify(body.slug || brief.primaryKeyword);
  // Competitor insights are only as real as the data behind them: with no research data, do not keep model speculation.
  const competitorSources = rc.context.competitors.flatMap((c) => c.pages.map((p) => p.url));
  const insights = rc.context.hasCompetitorData ? { ...body.competitorInsights, available: true, sources: competitorSources } : { commonTopics: [], importantSubtopics: [], formats: [], missingInformation: [], opportunities: [], available: false, sources: [] as string[] };
  const finalBrief = { ...body, competitorInsights: insights, seo: { ...body.seo, internalLinkOpportunities: links.map((l) => ({ destinationUrl: l.destinationUrl, anchorText: l.anchorText, reason: l.reason })) } };
  await ctx.step('generate_brief', 'completed', `${res.attempts} attempt(s)`);

  await ContentBrief.updateOne(
    { _id: brief._id },
    {
      $set: {
        status: 'brief_generated',
        brief: finalBrief,
        keywordData: { primary: rc.context.primary, secondary: rc.context.secondary, clusterId: rc.clusterId, cluster: rc.context.cluster, retrievedFrom: `research:${String(research._id)}` },
        internalLinks: links,
        relatedQuestions: rc.context.relatedQuestions,
        dataNotes: rc.context.dataNotes,
        secondaryKeywords: brief.secondaryKeywords.length ? brief.secondaryKeywords : rc.secondaryKeywords,
        provider: tracker.provider,
        model: tracker.model,
        synthetic: tracker.synthetic || getProvider().synthetic,
        usage: tracker.usage,
        error: null,
        revisionNotes: null,
        updatedAt: new Date(),
      },
    },
  );
  await ctx.progress(100);
}

export const failBrief = (briefId: string, message: string, usage?: unknown) => ContentBrief.updateOne({ _id: briefId }, { $set: { status: 'failed', error: message, updatedAt: new Date(), ...(usage ? { usage } : {}) } });

// ---------------------------------------------------------------- edit / approve
export async function getBrief(briefId: string, projectId?: string) {
  return serBrief(await mustBrief(briefId, projectId));
}

export async function patchBrief(briefId: string, patch: Record<string, any>) {
  const b = await mustBrief(briefId);
  if (b.status === 'generating') throw new AppError(409, 'BRIEF_BUSY', 'The brief is still being generated');
  if (['archived', 'rejected', 'failed'].includes(b.status) && patch.status !== 'archived') throw new AppError(409, 'BRIEF_LOCKED', `A ${b.status} brief cannot be edited`);
  if (b.status === 'approved' && !patch.reopen && patch.status !== 'archived') throw new AppError(409, 'BRIEF_APPROVED', 'This brief is approved. Send "reopen": true to edit it (it then needs approval again).');
  const $set: Record<string, unknown> = { updatedAt: new Date() };
  for (const k of ['topic', 'targetAudience', 'note'] as const) if (patch[k] !== undefined) $set[k] = patch[k] === null ? null : sanitizeText(patch[k]);
  if (patch.primaryKeyword !== undefined) $set.primaryKeyword = sanitizeText(patch.primaryKeyword);
  if (patch.secondaryKeywords !== undefined) $set.secondaryKeywords = uniq((patch.secondaryKeywords as string[]).map((s) => sanitizeText(s)).filter(Boolean));
  if (patch.searchIntent !== undefined) $set.searchIntent = patch.searchIntent;
  if (patch.facts !== undefined) $set.facts = cleanFacts(patch.facts);
  if (patch.brandVoiceId !== undefined) {
    await loadBrandVoice(String(b.projectId), patch.brandVoiceId);
    $set.brandVoiceId = patch.brandVoiceId ? oid(patch.brandVoiceId) : null;
  }
  if (patch.brief && b.brief) {
    const merged = { ...b.brief, ...patch.brief };
    const parsed = briefBodySchema.safeParse(merged);
    if (!parsed.success) throw new ValidationError('Edited brief is not valid', parsed.error.flatten());
    const body = deepSanitize(parsed.data);
    $set.brief = { ...body, competitorInsights: { ...body.competitorInsights, available: b.brief.competitorInsights?.available ?? false, sources: b.brief.competitorInsights?.sources ?? [] }, seo: { ...body.seo, internalLinkOpportunities: b.brief.seo?.internalLinkOpportunities ?? [] } };
  }
  if (b.status === 'approved' || patch.reopen) {
    $set.status = 'brief_generated';
    $set.approvedAt = null;
    $set.approvedBy = null;
  }
  if (patch.status === 'archived') {
    assertBriefTransition(b.status, 'archived');
    $set.status = 'archived';
  }
  // Any content edit invalidates an approved outline: it was approved against the old brief.
  if (b.outlineStatus === 'approved' && (patch.brief || patch.primaryKeyword || patch.facts)) $set.outlineStatus = 'outline_generated';
  await ContentBrief.updateOne({ _id: briefId }, { $set });
  return getBrief(briefId);
}

export async function approveBrief(briefId: string, actor: string) {
  const b = await mustBrief(briefId);
  assertBriefTransition(b.status, 'approved');
  if (!b.brief) throw new AppError(409, 'BRIEF_EMPTY', 'The brief has no generated content to approve');
  await ContentBrief.updateOne({ _id: briefId }, { $set: { status: 'approved', approvedAt: new Date(), approvedBy: actor, revisionNotes: null, updatedAt: new Date() } });
  return getBrief(briefId);
}

export async function requestBriefRevision(briefId: string, notes: string) {
  const b = await mustBrief(briefId);
  assertBriefTransition(b.status, 'needs_revision');
  await ContentBrief.updateOne({ _id: briefId }, { $set: { status: 'needs_revision', revisionNotes: sanitizeText(notes), approvedAt: null, approvedBy: null, updatedAt: new Date() } });
  return getBrief(briefId);
}

/** Regenerates a brief that needs revision (the editor's notes are given to the model). Starts a new brief job. */
export async function regenerateBrief(briefId: string, actor = 'api') {
  const b = await mustBrief(briefId);
  if (b.status !== 'needs_revision') throw new AppError(409, 'INVALID_STATUS_TRANSITION', 'Only a brief marked "needs_revision" can be regenerated');
  const provider = getProvider();
  await ContentBrief.updateOne({ _id: briefId }, { $set: { status: 'generating', updatedAt: new Date() } });
  const { job, deduplicated } = await createJob({ projectId: String(b.projectId), researchId: String(b.researchId), type: 'brief', refs: { briefId }, actor, keyParts: [briefId, 'regen', b.revisionNotes ?? ''], provider: { name: provider.name, model: provider.model, synthetic: provider.synthetic } });
  if (!deduplicated) await dispatchJob(String(job._id));
  return { brief: await getBrief(briefId), job, deduplicated };
}

// ---------------------------------------------------------------- outline
export async function createOutline(briefId: string, opts: { sectionId?: string | null; note?: string | null }, actor = 'api') {
  const b = await mustBrief(briefId);
  if (b.status !== 'approved') throw new AppError(409, 'BRIEF_NOT_APPROVED', 'Approve the brief before generating an outline');
  if (b.outlineStatus === 'generating') throw new AppError(409, 'OUTLINE_BUSY', 'An outline is already being generated');
  if (opts.sectionId) {
    if (!b.outline) throw new AppError(409, 'NO_OUTLINE', 'There is no outline yet; generate the full outline first');
    if (!(b.outline.sections as OutlineSection[]).some((s) => s.id === opts.sectionId)) throw new NotFoundError('Outline section');
  }
  const provider = getProvider();
  const { job, deduplicated } = await createJob({ projectId: String(b.projectId), researchId: String(b.researchId), type: 'outline', refs: { briefId, sectionId: opts.sectionId ?? null }, input: { note: opts.note ?? null }, actor, keyParts: [briefId, opts.sectionId ?? 'all', opts.note ?? '', b.updatedAt?.toISOString?.() ?? ''], provider: { name: provider.name, model: provider.model, synthetic: provider.synthetic } });
  if (deduplicated) return { brief: serBrief(b), job, deduplicated: true };
  await ContentBrief.updateOne({ _id: briefId }, { $set: { outlineStatus: 'generating', updatedAt: new Date() } });
  await dispatchJob(String(job._id));
  return { brief: await getBrief(briefId), job, deduplicated: false };
}

export async function runOutlineJob(ctx: JobCtx) {
  const { job, tracker } = ctx;
  const brief = await mustBrief(String(job.refs.briefId));
  const sectionId: string | null = job.refs.sectionId ?? null;
  const note: string | null = job.input?.note ?? null;
  const projectId = String(brief.projectId);
  const [voice] = await Promise.all([loadBrandVoice(projectId, brief.brandVoiceId ? String(brief.brandVoiceId) : null)]);
  const title: string = brief.brief.titleSuggestions[0] ?? brief.topic;
  const common = { contentType: brief.contentType, title, primaryKeyword: brief.primaryKeyword, secondaryKeywords: brief.secondaryKeywords, intent: brief.searchIntent, audience: brief.targetAudience, brief: brief.brief, links: brief.internalLinks, voice };

  if (sectionId) {
    const current = (brief.outline.sections as OutlineSection[]).find((s) => s.id === sectionId) ?? null;
    await ctx.step('regenerate_section', 'running', sectionId);
    const built = buildOutlinePrompt({ ...common, section: { id: sectionId, heading: current?.heading ?? '', current, siblings: (brief.outline.sections as OutlineSection[]).filter((s) => s.id !== sectionId).map((s) => s.heading), note } });
    const res = await generate(tracker, { task: 'outline_section', system: built.system, prompt: built.prompt, schema: outlineSectionSchema, shape: OUTLINE_SECTION_SHAPE, context: built.context, bypassCache: true });
    const fresh = deepSanitize(res.data);
    const sections = (brief.outline.sections as OutlineSection[]).map((s) => (s.id === sectionId ? { ...s, heading: fresh.heading, level: fresh.level, keyPoints: fresh.keyPoints, questionsToAnswer: fresh.questionsToAnswer, examples: fresh.examples, internalLinkOpportunities: fresh.internalLinkOpportunities, role: fresh.role ?? s.role ?? null } : s));
    await ContentBrief.updateOne({ _id: brief._id }, { $set: { 'outline.sections': sections, outlineStatus: 'outline_generated', usage: tracker.usage, updatedAt: new Date() } });
    await ctx.step('regenerate_section', 'completed');
  } else {
    await ctx.step('generate_outline', 'running');
    const built = buildOutlinePrompt(common);
    const res = await generate(tracker, { task: 'outline', system: built.system, prompt: built.prompt, schema: outlineSchema, shape: OUTLINE_SHAPE, context: built.context, cacheable: !note, bypassCache: !!note });
    const o = deepSanitize(res.data);
    const outline: ContentOutline = { title: o.title, introductionPurpose: o.introductionPurpose, sections: assignIds(o.sections), conclusionPurpose: o.conclusionPurpose, ctaRecommendation: o.ctaRecommendation };
    await ContentBrief.updateOne({ _id: brief._id }, { $set: { outline, outlineStatus: 'outline_generated', provider: tracker.provider, model: tracker.model, usage: tracker.usage, updatedAt: new Date() } });
    await ctx.step('generate_outline', 'completed', `${outline.sections.length} sections`);
  }
  await ctx.progress(100);
}

export const failOutline = (briefId: string, message: string) => ContentBrief.updateOne({ _id: briefId }, { $set: { outlineStatus: 'failed', error: message, updatedAt: new Date() } });

export async function patchOutline(briefId: string, patch: { title?: string; introductionPurpose?: string; conclusionPurpose?: string; ctaRecommendation?: string; sections?: any[] }) {
  const b = await mustBrief(briefId);
  if (!b.outline) throw new AppError(409, 'NO_OUTLINE', 'There is no outline to edit; generate one first');
  if (b.outlineStatus === 'generating') throw new AppError(409, 'OUTLINE_BUSY', 'The outline is being generated');
  const sections = patch.sections ? assignIds(deepSanitize(patch.sections)) : b.outline.sections;
  const outline: ContentOutline = {
    title: patch.title !== undefined ? sanitizeText(patch.title) : b.outline.title,
    introductionPurpose: patch.introductionPurpose !== undefined ? sanitizeText(patch.introductionPurpose) : b.outline.introductionPurpose,
    conclusionPurpose: patch.conclusionPurpose !== undefined ? sanitizeText(patch.conclusionPurpose) : b.outline.conclusionPurpose,
    ctaRecommendation: patch.ctaRecommendation !== undefined ? sanitizeText(patch.ctaRecommendation) : b.outline.ctaRecommendation,
    sections,
  };
  const check = outlineSchema.safeParse(outline);
  if (!check.success) throw new ValidationError('Edited outline is not valid', check.error.flatten());
  // An edit means a human must look at it again before it is approved for generation.
  await ContentBrief.updateOne({ _id: briefId }, { $set: { outline, outlineStatus: 'outline_generated', updatedAt: new Date() } });
  return getBrief(briefId);
}

export async function approveOutline(briefId: string) {
  const b = await mustBrief(briefId);
  if (!b.outline || !['outline_generated', 'approved'].includes(b.outlineStatus)) throw new AppError(409, 'NO_OUTLINE', 'Generate an outline before approving it');
  await ContentBrief.updateOne({ _id: briefId }, { $set: { outlineStatus: 'approved', updatedAt: new Date() } });
  return getBrief(briefId);
}
