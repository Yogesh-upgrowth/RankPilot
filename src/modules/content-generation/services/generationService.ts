import { AppError, NotFoundError, ValidationError } from '../../../shared/errors';
import { ContentVersion, GeneratedContent } from '../models';
import { buildContentPrompt, buildFaqAnswerPrompt, buildMetadataPrompt, buildSectionEditPrompt, type EditInstruction } from '../prompts/writing';
import { getProvider } from '../providers/factory';
import { CONTENT_SHAPE, FAQ_ANSWER_SHAPE, METADATA_SHAPE, SECTION_REWRITE_SHAPE, faqAnswerSchema, generatedContentSchema, metadataSchema, sectionRewriteSchema, type GeneratedContentDraft } from '../schemas';
import { getTemplate } from '../templates';
import { CONTENT_SCHEMA_VERSION, CONTENT_TRANSITIONS, emptyUsage, type ContentBodySnapshot, type ContentFaq, type ContentSection, type ContentStatus, type GeneratedSeoContent, type InternalLinkSuggestion, type SearchIntent, type TokenUsage } from '../types';
import { deepSanitize, hash, normalizeUrl, sanitizeText, slugify } from '../utils/text';
import { mustBrief } from './briefService';
import { knownUrlSet, loadBrandVoice, loadPageContext, oid, pageInventory } from './context';
import { createJob, dispatchJob, type JobCtx } from './jobs';
import { addUsage, estimateJob, generate, UsageTracker } from './llm';
import { computeQuality, snapshotOf } from './qualityService';

// ---------------------------------------------------------------- contract / serialisation
export const toContract = (c: any): GeneratedSeoContent => ({
  schemaVersion: CONTENT_SCHEMA_VERSION,
  contentId: String(c._id),
  projectId: String(c.projectId),
  researchId: String(c.researchId),
  briefId: String(c.briefId),
  contentType: c.contentType,
  purpose: c.purpose,
  sourcePageId: c.sourcePageId ? String(c.sourcePageId) : null,
  metadata: { title: c.title, slug: c.slug, seoTitle: c.seoTitle, metaDescription: c.metaDescription },
  targeting: { primaryKeyword: c.targeting.primaryKeyword, secondaryKeywords: c.targeting.secondaryKeywords ?? [], searchIntent: c.targeting.searchIntent as SearchIntent, targetAudience: c.targeting.targetAudience ?? null, country: c.targeting.country, language: c.targeting.language },
  body: { introduction: c.body?.introduction ?? '', sections: c.body?.sections ?? [], conclusion: c.body?.conclusion ?? '' },
  faqs: c.faqs ?? [],
  extras: c.extras ?? {},
  internalLinks: c.internalLinks ?? [],
  claimsToVerify: c.claimsToVerify ?? [],
  quality: { status: c.quality?.status ?? 'not_checked', score: c.quality?.score ?? null, issues: (c.quality?.issues ?? []).filter((i: any) => i.severity !== 'info').map((i: any) => `${i.severity}: ${i.message}`) },
  generatedBy: { provider: c.provider ?? 'unknown', model: c.model ?? null, synthetic: !!c.synthetic },
  status: c.status,
  version: c.version,
  generatedAt: (c.generatedAt ?? c.createdAt ?? new Date()).toISOString?.() ?? String(c.generatedAt),
});

/** API shape: the stable contract plus workflow/cost details (additive fields only). */
export const serContent = (c: any) => ({
  ...toContract(c),
  workflow: { statusHistory: c.statusHistory ?? [], reviewNotes: c.reviewNotes ?? null, approvedAt: c.approvedAt ?? null, approvedBy: c.approvedBy ?? null, error: c.error ?? null },
  usage: c.usage,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

export async function mustContent(contentId: string, projectId?: string) {
  const c: any = await GeneratedContent.findOne({ _id: contentId, ...(projectId ? { projectId: oid(projectId) } : {}) }).lean();
  if (!c) throw new NotFoundError('Content');
  return c;
}
export const getContent = async (contentId: string, projectId?: string) => serContent(await mustContent(contentId, projectId));

// ---------------------------------------------------------------- status machine
export function assertTransition(from: ContentStatus, to: ContentStatus) {
  if (!CONTENT_TRANSITIONS[from]?.includes(to)) throw new AppError(409, 'INVALID_STATUS_TRANSITION', `Content cannot move from "${from}" to "${to}"`, { from, to, allowed: CONTENT_TRANSITIONS[from] });
}

/** Validated transition that records who moved it, when and why. */
export async function transition(contentId: string, to: ContentStatus, actor: string, note: string | null = null, extra: Record<string, unknown> = {}) {
  const c: any = await GeneratedContent.findById(contentId).select('status').lean();
  if (!c) throw new NotFoundError('Content');
  assertTransition(c.status, to);
  await GeneratedContent.updateOne({ _id: contentId }, { $set: { status: to, updatedAt: new Date(), ...extra }, $push: { statusHistory: { from: c.status, to, at: new Date(), actor, note } } });
}

// ---------------------------------------------------------------- versions (append-only)
async function writeVersion(contentId: string, v: { changeType: string; description: string; actor: string; previous: ContentBodySnapshot | null; snapshot: ContentBodySnapshot; restoredFrom?: number | null }) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const bumped: any = await GeneratedContent.findOneAndUpdate({ _id: contentId }, { $inc: { version: 1 } }, { new: true }).select('version').lean();
    try {
      await ContentVersion.create({ contentId: oid(contentId), version: bumped.version, changeType: v.changeType, changeDescription: sanitizeText(v.description), actor: v.actor, previousSnapshot: v.previous, snapshot: v.snapshot, snapshotHash: hash(v.snapshot), restoredFromVersion: v.restoredFrom ?? null });
      return bumped.version as number;
    } catch (err: any) {
      if (err?.code !== 11000) throw err;
    }
  }
  throw new AppError(500, 'VERSION_CONFLICT', 'Could not allocate a version number');
}

const snapshotFields = (s: ContentBodySnapshot) => ({
  title: s.title,
  slug: s.slug,
  seoTitle: s.seoTitle,
  metaDescription: s.metaDescription,
  body: { introduction: s.introduction, sections: s.sections, conclusion: s.conclusion },
  faqs: s.faqs,
  extras: s.extras,
  claimsToVerify: s.claimsToVerify,
});

/** Normalises a model draft (or an edit) into the stored snapshot: sanitised text, stable ids, valid extras. */
export function buildSnapshot(draft: GeneratedContentDraft | Record<string, any>, family: string, fallback?: ContentBodySnapshot): ContentBodySnapshot {
  const d: any = deepSanitize(draft);
  const used = new Set<string>(((d.sections ?? []) as any[]).map((s) => s.id).filter(Boolean));
  let n = 0;
  const sections: ContentSection[] = ((d.sections ?? fallback?.sections ?? []) as any[]).map((s) => {
    let id: string | undefined = s.id;
    if (!id) {
      do n += 1;
      while (used.has(`s${n}`));
      id = `s${n}`;
      used.add(id);
    }
    return { id, heading: String(s.heading ?? ''), level: s.level === 3 ? 3 : 2, content: String(s.content ?? ''), role: s.role ?? null };
  });
  const fUsed = new Set<string>(((d.faqs ?? []) as any[]).map((f) => f.id).filter(Boolean));
  let fn = 0;
  const faqs: ContentFaq[] = ((d.faqs ?? fallback?.faqs ?? []) as any[]).map((f) => {
    let id: string | undefined = f.id;
    if (!id) {
      do fn += 1;
      while (fUsed.has(`f${fn}`));
      id = `f${fn}`;
      fUsed.add(id);
    }
    return { id, question: String(f.question ?? ''), answer: String(f.answer ?? ''), relatedKeyword: f.relatedKeyword ?? null, evidence: f.evidence ?? null, targetSection: f.targetSection ?? null };
  });
  const extras: Record<string, unknown> = { ...(d.extras ?? fallback?.extras ?? {}) };
  if (family === 'product') {
    extras.specifications = (Array.isArray(extras.specifications) ? extras.specifications : []).filter((s: any) => s && typeof s.name === 'string' && typeof s.value === 'string').map((s: any) => ({ name: s.name, value: s.value }));
  }
  const title = String(d.title ?? fallback?.title ?? '');
  return {
    title,
    slug: slugify(String(d.slug || fallback?.slug || title)),
    seoTitle: String(d.seoTitle ?? fallback?.seoTitle ?? ''),
    metaDescription: String(d.metaDescription ?? fallback?.metaDescription ?? ''),
    introduction: String(d.introduction ?? fallback?.introduction ?? ''),
    sections,
    conclusion: String(d.conclusion ?? fallback?.conclusion ?? ''),
    faqs,
    extras,
    claimsToVerify: ((d.claimsToVerify ?? fallback?.claimsToVerify ?? []) as string[]).map(String),
  };
}

export async function listVersions(contentId: string, projectId?: string) {
  await mustContent(contentId, projectId);
  const rows: any[] = await ContentVersion.find({ contentId: oid(contentId) }).sort({ version: -1 }).select('-snapshot -previousSnapshot').lean();
  return { items: rows.map((v) => ({ versionId: String(v._id), version: v.version, changeType: v.changeType, changeDescription: v.changeDescription, actor: v.actor, restoredFromVersion: v.restoredFromVersion, snapshotHash: v.snapshotHash, createdAt: v.createdAt })), total: rows.length };
}

async function mustVersion(contentId: string, versionId: string) {
  const v: any = await ContentVersion.findOne({ _id: versionId, contentId: oid(contentId) }).lean();
  if (!v) throw new NotFoundError('Version');
  return v;
}

export async function getVersion(contentId: string, versionId: string, projectId?: string) {
  await mustContent(contentId, projectId);
  const v = await mustVersion(contentId, versionId);
  return { versionId: String(v._id), version: v.version, changeType: v.changeType, changeDescription: v.changeDescription, actor: v.actor, snapshot: v.snapshot, snapshotHash: v.snapshotHash, integrityOk: hash(v.snapshot) === v.snapshotHash, createdAt: v.createdAt };
}

/** Section-level diff between two snapshots: which parts were added, removed or changed. */
export function diffSnapshots(a: ContentBodySnapshot, b: ContentBodySnapshot) {
  const scalar = (['title', 'slug', 'seoTitle', 'metaDescription', 'introduction', 'conclusion'] as const).filter((k) => a[k] !== b[k]).map((k) => ({ field: k, from: a[k], to: b[k] }));
  const byId = (xs: { id: string }[]) => new Map(xs.map((x) => [x.id, x]));
  const as = byId(a.sections);
  const bs = byId(b.sections);
  const sections = [
    ...[...bs.values()].filter((s) => !as.has(s.id)).map((s) => ({ id: s.id, change: 'added', heading: (s as ContentSection).heading })),
    ...[...as.values()].filter((s) => !bs.has(s.id)).map((s) => ({ id: s.id, change: 'removed', heading: (s as ContentSection).heading })),
    ...[...bs.values()].filter((s) => as.has(s.id) && JSON.stringify(as.get(s.id)) !== JSON.stringify(s)).map((s) => ({ id: s.id, change: 'changed', heading: (s as ContentSection).heading })),
  ];
  const fa = byId(a.faqs);
  const fb = byId(b.faqs);
  const faqs = [
    ...[...fb.keys()].filter((id) => !fa.has(id)).map((id) => ({ id, change: 'added' })),
    ...[...fa.keys()].filter((id) => !fb.has(id)).map((id) => ({ id, change: 'removed' })),
    ...[...fb.entries()].filter(([id, f]) => fa.has(id) && JSON.stringify(fa.get(id)) !== JSON.stringify(f)).map(([id]) => ({ id, change: 'changed' })),
  ];
  return { fields: scalar, sections, faqs, extrasChanged: JSON.stringify(a.extras) !== JSON.stringify(b.extras), identical: scalar.length === 0 && sections.length === 0 && faqs.length === 0 && JSON.stringify(a.extras) === JSON.stringify(b.extras) };
}

export async function compareVersions(contentId: string, fromId: string, toId: string, projectId?: string) {
  await mustContent(contentId, projectId);
  const [a, b] = await Promise.all([mustVersion(contentId, fromId), mustVersion(contentId, toId)]);
  return { from: { versionId: fromId, version: a.version }, to: { versionId: toId, version: b.version }, diff: diffSnapshots(a.snapshot, b.snapshot) };
}

// ---------------------------------------------------------------- apply a new snapshot (edit / regenerate / restore)
const REVIEW_NOTE_RESET = { reviewNotes: null, approvedAt: null, approvedBy: null };

/** Guards approved content: it is never overwritten unless the caller explicitly confirms. */
function assertWritable(c: any, confirm: boolean | undefined) {
  if (c.status === 'archived') throw new AppError(409, 'CONTENT_ARCHIVED', 'Archived content cannot be changed');
  if (c.status === 'approved' && !confirm) throw new AppError(409, 'CONTENT_APPROVED', 'This content is approved. Send "confirmOverwriteApproved": true to change it (it then needs review again; the approved version is kept in history).');
}

/**
 * Stores a new snapshot as a new version, then re-runs the deterministic quality checks (free) and moves the content to
 * pending_review. The previous version is preserved in ContentVersion; nothing is overwritten in history.
 */
export async function commitSnapshot(contentId: string, snapshot: ContentBodySnapshot, meta: { changeType: string; description: string; actor: string; restoredFrom?: number | null; usage?: TokenUsage; provider?: { provider: string | null; model: string | null; synthetic: boolean }; aiReview?: boolean; tracker?: any }) {
  const before: any = await mustContent(contentId);
  const previous = snapshotOf(before);
  const $set: Record<string, unknown> = { ...snapshotFields(snapshot), ...REVIEW_NOTE_RESET, updatedAt: new Date(), error: null };
  if (meta.usage) $set.usage = addUsage(before.usage ?? emptyUsage(), meta.usage);
  if (meta.provider) Object.assign($set, { provider: meta.provider.provider, model: meta.provider.model, synthetic: meta.provider.synthetic });
  await GeneratedContent.updateOne({ _id: contentId }, { $set });
  const version = await writeVersion(contentId, { changeType: meta.changeType, description: meta.description, actor: meta.actor, previous, snapshot, restoredFrom: meta.restoredFrom });
  await transitionToContentGenerated(contentId, before.status, meta.actor, meta.description);
  const fresh = await mustContent(contentId);
  try {
    const quality = await computeQuality(fresh, { aiReview: meta.aiReview, tracker: meta.tracker });
    await GeneratedContent.updateOne({ _id: contentId }, { $set: { quality } });
    await transition(contentId, 'quality_checked', 'system', `Quality ${quality.status} (${quality.score}/100)`);
    await transition(contentId, 'pending_review', 'system', 'Ready for human review');
  } catch (err) {
    // Content is saved and versioned; only the automated check failed. It can be re-run via the quality-check endpoint.
    await GeneratedContent.updateOne({ _id: contentId }, { $set: { error: `Quality check failed: ${(err as Error).message}` } });
  }
  return version;
}

async function transitionToContentGenerated(contentId: string, from: ContentStatus, actor: string, note: string) {
  if (from === 'content_generated' || from === 'generating') {
    if (from === 'generating') await transition(contentId, 'content_generated', actor, note);
    return;
  }
  await transition(contentId, 'content_generated', actor, note);
}

// ---------------------------------------------------------------- create / regenerate (jobs)
export interface CreateContentInput {
  projectId?: string;
  briefId: string;
  allowUnapprovedOutline?: boolean;
  dryRun?: boolean;
  instruction?: string | null;
  force?: boolean;
}

export async function createContent(input: CreateContentInput, actor = 'api') {
  const brief = await mustBrief(input.briefId, input.projectId);
  if (brief.status !== 'approved') throw new AppError(409, 'BRIEF_NOT_APPROVED', 'Content can only be generated from an approved brief');
  if (brief.outline && brief.outlineStatus !== 'approved' && !input.allowUnapprovedOutline) {
    throw new AppError(409, 'OUTLINE_NOT_APPROVED', 'This brief has an outline that is not approved. Approve it, or send "allowUnapprovedOutline": true to generate from it anyway.');
  }
  const template = getTemplate(brief.contentType);
  const estimate = estimateJob(JSON.stringify(brief.brief).length + JSON.stringify(brief.outline ?? '').length + brief.facts.join(' ').length + 5000, Math.round(template.wordRange.max * 1.6) + 900);
  if (input.dryRun) return { dryRun: true as const, estimate, template: { type: template.type, family: template.family, wordRange: template.wordRange } };

  const existing: any = await GeneratedContent.findOne({ briefId: brief._id, status: { $nin: ['archived', 'rejected', 'failed'] } }).lean();
  if (existing && !input.force) throw new AppError(409, 'CONTENT_EXISTS', 'Content already exists for this brief. Regenerate it instead, or send "force": true to create another.', { contentId: String(existing._id) });

  const provider = getProvider();
  const doc = await GeneratedContent.create({
    projectId: brief.projectId,
    researchId: brief.researchId,
    briefId: brief._id,
    contentType: brief.contentType,
    purpose: brief.existingPageId ? 'improve_existing' : 'new_content',
    sourcePageId: brief.existingPageId ?? null,
    targeting: { primaryKeyword: brief.primaryKeyword, secondaryKeywords: brief.secondaryKeywords, searchIntent: brief.searchIntent, targetAudience: brief.targetAudience ?? null, country: brief.target.country, language: brief.target.language, brandVoiceId: brief.brandVoiceId ? String(brief.brandVoiceId) : null },
    internalLinks: brief.internalLinks ?? [],
    status: 'generating',
    synthetic: provider.synthetic,
  });
  const { job, deduplicated } = await createJob({
    projectId: String(brief.projectId),
    researchId: String(brief.researchId),
    type: 'content',
    refs: { briefId: String(brief._id), contentId: String(doc._id) },
    input: { instruction: input.instruction ?? null, allowUnapprovedOutline: !!input.allowUnapprovedOutline },
    actor,
    estimate,
    keyParts: [String(brief._id), input.instruction ?? '', brief.updatedAt?.toISOString?.() ?? ''],
    provider: { name: provider.name, model: provider.model, synthetic: provider.synthetic },
  }).catch(async (err) => {
    await GeneratedContent.deleteOne({ _id: doc._id });
    throw err;
  });
  if (deduplicated) {
    await GeneratedContent.deleteOne({ _id: doc._id });
    return { content: await getContent(String(job.refs.contentId)), job, deduplicated: true, estimate };
  }
  await dispatchJob(String(job._id));
  return { content: serContent(doc.toObject()), job, deduplicated: false, estimate };
}

export async function regenerateContent(contentId: string, opts: { instruction?: string | null; confirmOverwriteApproved?: boolean }, actor = 'api') {
  const c = await mustContent(contentId);
  assertWritable(c, opts.confirmOverwriteApproved);
  if (c.status === 'generating') throw new AppError(409, 'CONTENT_BUSY', 'Content is still being generated');
  const provider = getProvider();
  const { job, deduplicated } = await createJob({ projectId: String(c.projectId), researchId: String(c.researchId), type: 'content', refs: { briefId: String(c.briefId), contentId }, input: { instruction: opts.instruction ?? null, regenerate: true }, actor, keyParts: [contentId, 'regen', opts.instruction ?? '', String(c.version)], provider: { name: provider.name, model: provider.model, synthetic: provider.synthetic } });
  if (!deduplicated) await dispatchJob(String(job._id));
  return { content: serContent(c), job, deduplicated };
}

export async function regenerateSection(contentId: string, targetId: string, opts: { instruction: EditInstruction; tone?: string | null; note?: string | null; confirmOverwriteApproved?: boolean }, actor = 'api') {
  const c = await mustContent(contentId);
  assertWritable(c, opts.confirmOverwriteApproved);
  if (c.status === 'generating') throw new AppError(409, 'CONTENT_BUSY', 'Content is still being generated');
  resolveTarget(c, targetId); // 404s early for unknown ids
  const provider = getProvider();
  const { job, deduplicated } = await createJob({ projectId: String(c.projectId), researchId: String(c.researchId), type: 'section', refs: { briefId: String(c.briefId), contentId, targetId }, input: { instruction: opts.instruction, tone: opts.tone ?? null, note: opts.note ?? null }, actor, keyParts: [contentId, targetId, opts.instruction, opts.tone ?? '', opts.note ?? '', String(c.version)], provider: { name: provider.name, model: provider.model, synthetic: provider.synthetic } });
  if (!deduplicated) await dispatchJob(String(job._id));
  return { content: serContent(c), job, deduplicated };
}

// ---------------------------------------------------------------- job: full generation
export async function runContentJob(ctx: JobCtx) {
  const { job, tracker } = ctx;
  const contentId = String(job.refs.contentId);
  const content = await mustContent(contentId);
  const brief = await mustBrief(String(content.briefId));
  const projectId = String(content.projectId);
  const regenerating = !!job.input?.regenerate;
  const template = getTemplate(content.contentType);

  await ctx.step('load_context', 'running');
  const [voice, page, inventory] = await Promise.all([
    loadBrandVoice(projectId, brief.brandVoiceId ? String(brief.brandVoiceId) : null),
    brief.existingPageId ? loadPageContext(projectId, String(brief.existingPageId)) : Promise.resolve(null),
    pageInventory(projectId),
  ]);
  // Re-verify stored link suggestions against the current crawl: a page may have been dropped since the brief was made.
  const known = knownUrlSet(inventory);
  const links: InternalLinkSuggestion[] = ((brief.internalLinks ?? []) as InternalLinkSuggestion[]).filter((l) => known.has(normalizeUrl(l.destinationUrl)));
  await ctx.step('load_context', 'completed', `${links.length} verified link(s)`);
  await ctx.progress(20);
  await ctx.checkCancel();

  await ctx.step('generate', 'running');
  const built = buildContentPrompt({
    contentType: content.contentType,
    primaryKeyword: brief.primaryKeyword,
    secondaryKeywords: brief.secondaryKeywords,
    intent: brief.searchIntent,
    audience: brief.targetAudience ?? null,
    target: brief.target,
    title: brief.brief.titleSuggestions[0] ?? brief.topic,
    brief: brief.brief,
    outline: brief.outline && (brief.outlineStatus === 'approved' || job.input?.allowUnapprovedOutline || regenerating) ? brief.outline : null,
    relatedQuestions: brief.relatedQuestions ?? [],
    page,
    links,
    facts: brief.facts ?? [],
    voice,
    instruction: job.input?.instruction ?? null,
    businessName: voice?.brandName ?? null,
  });
  let draft;
  try {
    draft = await generate(tracker, { task: 'content', system: built.system, prompt: built.prompt, schema: generatedContentSchema, shape: CONTENT_SHAPE, context: built.context, bypassCache: true });
  } catch (err) {
    await ctx.step('generate', 'failed', null, (err as Error).message);
    throw err;
  }
  await ctx.step('generate', 'completed', `${draft.attempts} attempt(s)`);
  await ctx.progress(70);
  await ctx.checkCancel();

  await ctx.step('save', 'running');
  const snapshot = buildSnapshot(draft.data, template.family);
  const synthetic = tracker.synthetic || getProvider().synthetic;
  if (regenerating) {
    await commitSnapshot(contentId, snapshot, { changeType: 'regenerated', description: job.input?.instruction ? `Regenerated: ${job.input.instruction}` : 'Regenerated the full document', actor: job.actor ?? 'api', usage: tracker.usage, provider: { provider: tracker.provider, model: tracker.model, synthetic } });
  } else {
    await GeneratedContent.updateOne({ _id: contentId }, { $set: { ...snapshotFields(snapshot), internalLinks: links, provider: tracker.provider, model: tracker.model, synthetic, usage: tracker.usage, generatedAt: new Date(), updatedAt: new Date() } });
    await writeVersion(contentId, { changeType: 'generated', description: 'Initial generation', actor: 'system', previous: null, snapshot });
    await transition(contentId, 'content_generated', 'system', 'Generated from approved brief');
  }
  await ctx.step('save', 'completed');
  await ctx.progress(85);

  if (!regenerating) {
    await ctx.step('quality', 'running');
    try {
      const fresh = await mustContent(contentId);
      const quality = await computeQuality(fresh);
      await GeneratedContent.updateOne({ _id: contentId }, { $set: { quality } });
      await transition(contentId, 'quality_checked', 'system', `Quality ${quality.status} (${quality.score}/100)`);
      await transition(contentId, 'pending_review', 'system', 'Ready for human review');
      await ctx.step('quality', 'completed', `${quality.status}, score ${quality.score}`);
    } catch (err) {
      // The document and its first version are saved; only the automated check failed. Keep them (partial result).
      await ctx.step('quality', 'failed', null, (err as Error).message);
      await GeneratedContent.updateOne({ _id: contentId }, { $set: { error: `Quality check failed: ${(err as Error).message}` } });
      await ctx.markPartial();
    }
  }
  await ctx.progress(100);
}

export async function failContent(contentId: string, message: string, usage?: unknown) {
  const c: any = await GeneratedContent.findById(contentId).select('status version').lean();
  if (!c) return;
  // A first generation that never produced a version becomes "failed"; an existing document keeps its content and status.
  if (c.status === 'generating') await transition(contentId, 'failed', 'system', message.slice(0, 300), { error: message, ...(usage ? { usage } : {}) });
  else await GeneratedContent.updateOne({ _id: contentId }, { $set: { error: message, updatedAt: new Date() } });
}

// ---------------------------------------------------------------- job: one section / part
type TargetKind = { kind: 'section'; section: ContentSection } | { kind: 'introduction' } | { kind: 'conclusion' } | { kind: 'metadata' } | { kind: 'faq'; faq: ContentFaq };

export function resolveTarget(c: any, targetId: string): TargetKind {
  if (targetId === 'introduction') return { kind: 'introduction' };
  if (targetId === 'conclusion') return { kind: 'conclusion' };
  if (targetId === 'metadata') return { kind: 'metadata' };
  const section = (c.body?.sections ?? []).find((s: ContentSection) => s.id === targetId);
  if (section) return { kind: 'section', section };
  const faq = (c.faqs ?? []).find((f: ContentFaq) => f.id === targetId);
  if (faq) return { kind: 'faq', faq };
  throw new NotFoundError(`Section "${targetId}"`);
}

export async function runSectionJob(ctx: JobCtx) {
  const { job, tracker } = ctx;
  const contentId = String(job.refs.contentId);
  const targetId = String(job.refs.targetId);
  const c = await mustContent(contentId);
  const brief = await mustBrief(String(c.briefId));
  const voice = await loadBrandVoice(String(c.projectId), c.targeting?.brandVoiceId ?? null);
  const target = resolveTarget(c, targetId);
  const snap = snapshotOf(c);
  const instruction = job.input.instruction as EditInstruction;
  const base = { title: c.title, primaryKeyword: c.targeting.primaryKeyword, intent: c.targeting.searchIntent as SearchIntent, audience: c.targeting.targetAudience ?? null, facts: brief.facts ?? [], voice };
  await ctx.step('regenerate', 'running', targetId);
  let description = '';
  const next: ContentBodySnapshot = { ...snap, sections: snap.sections.map((s) => ({ ...s })), faqs: snap.faqs.map((f) => ({ ...f })) };

  if (target.kind === 'metadata') {
    const built = buildMetadataPrompt({ ...base, introduction: snap.introduction, secondaryKeywords: c.targeting.secondaryKeywords ?? [], currentSeoTitle: snap.seoTitle, currentMetaDescription: snap.metaDescription, note: job.input.note ?? null });
    const res = await generate(tracker, { task: 'metadata', system: built.system, prompt: built.prompt, schema: metadataSchema, shape: METADATA_SHAPE, context: built.context, bypassCache: true });
    const d = deepSanitize(res.data);
    next.seoTitle = d.seoTitle;
    next.metaDescription = d.metaDescription;
    if (d.slug) next.slug = slugify(d.slug);
    description = 'Rewrote SEO title and meta description';
  } else if (target.kind === 'faq') {
    const built = buildFaqAnswerPrompt({ question: target.faq.question, currentAnswer: target.faq.answer, note: job.input.note ?? null, title: c.title, primaryKeyword: base.primaryKeyword, facts: base.facts, voice });
    const res = await generate(tracker, { task: 'faq_answer', system: built.system, prompt: built.prompt, schema: faqAnswerSchema, shape: FAQ_ANSWER_SHAPE, context: built.context, bypassCache: true });
    const d = deepSanitize(res.data);
    next.faqs = next.faqs.map((f) => (f.id === target.faq.id ? { ...f, answer: d.answer, evidence: d.evidence ?? f.evidence } : f));
    description = `Regenerated FAQ answer ${target.faq.id}`;
  } else {
    const kind = target.kind;
    const current = kind === 'section' ? target.section.content : kind === 'introduction' ? snap.introduction : snap.conclusion;
    const built = buildSectionEditPrompt({ ...base, kind, heading: kind === 'section' ? target.section.heading : null, content: current, instruction, tone: job.input.tone ?? null, note: job.input.note ?? null, secondaryKeywords: c.targeting.secondaryKeywords ?? [], otherHeadings: snap.sections.filter((s) => kind !== 'section' || s.id !== (target as any).section.id).map((s) => s.heading) });
    const res = await generate(tracker, { task: 'section_rewrite', system: built.system, prompt: built.prompt, schema: sectionRewriteSchema, shape: SECTION_REWRITE_SHAPE, context: built.context, bypassCache: true });
    const d = deepSanitize(res.data);
    if (kind === 'introduction') next.introduction = d.content;
    else if (kind === 'conclusion') next.conclusion = d.content;
    else next.sections = next.sections.map((s) => (s.id === (target as any).section.id ? { ...s, content: d.content, heading: d.heading && d.heading.trim() ? d.heading : s.heading } : s));
    description = `${instruction.replace(/_/g, ' ')} applied to ${kind === 'section' ? `section ${(target as any).section.id}` : kind}`;
  }
  await ctx.step('regenerate', 'completed');
  await ctx.checkCancel();
  await commitSnapshot(contentId, next, { changeType: 'section_regenerated', description, actor: job.actor ?? 'api', usage: tracker.usage, provider: { provider: tracker.provider, model: tracker.model, synthetic: tracker.synthetic || getProvider().synthetic } });
  await ctx.progress(100);
}

// ---------------------------------------------------------------- manual edits
export async function editContent(contentId: string, patch: Record<string, any>, actor: string, projectId?: string) {
  const c = await mustContent(contentId, projectId);
  assertWritable(c, patch.confirmOverwriteApproved);
  if (c.status === 'generating') throw new AppError(409, 'CONTENT_BUSY', 'Content is still being generated');
  const snap = snapshotOf(c);
  const merged: any = { ...snap };
  for (const k of ['title', 'seoTitle', 'metaDescription', 'introduction', 'conclusion'] as const) if (patch[k] !== undefined) merged[k] = patch[k];
  if (patch.slug !== undefined) merged.slug = patch.slug;
  if (patch.sections !== undefined) merged.sections = patch.sections;
  if (patch.faqs !== undefined) merged.faqs = patch.faqs;
  if (patch.extras !== undefined) merged.extras = patch.extras;
  if (patch.claimsToVerify !== undefined) merged.claimsToVerify = patch.claimsToVerify;
  const next = buildSnapshot(merged, getTemplate(c.contentType).family, snap);
  if (diffSnapshots(snap, next).identical) throw new ValidationError('The edit does not change anything');
  const version = await commitSnapshot(contentId, next, { changeType: 'edited', description: patch.changeDescription || 'Manual edit', actor });
  return { content: await getContent(contentId), version };
}

export async function restoreVersion(contentId: string, versionId: string, actor: string, confirmOverwriteApproved: boolean | undefined, projectId?: string) {
  const c = await mustContent(contentId, projectId);
  assertWritable(c, confirmOverwriteApproved);
  const v = await mustVersion(contentId, versionId);
  if (hash(v.snapshot) !== v.snapshotHash) throw new AppError(409, 'VERSION_INTEGRITY', 'This version failed its integrity check and cannot be restored');
  if (diffSnapshots(snapshotOf(c), v.snapshot).identical) throw new ValidationError('The current content already matches that version');
  const version = await commitSnapshot(contentId, v.snapshot, { changeType: 'restored', description: `Restored version ${v.version}`, actor, restoredFrom: v.version });
  return { content: await getContent(contentId), version };
}

// ---------------------------------------------------------------- quality + review workflow
export async function runQualityCheck(contentId: string, opts: { aiReview?: boolean }, actor = 'api') {
  const c = await mustContent(contentId);
  if (c.status === 'generating') throw new AppError(409, 'CONTENT_BUSY', 'Content is still being generated');
  const tracker = new UsageTracker();
  const quality = await computeQuality(c, { aiReview: opts.aiReview, tracker });
  const $set: Record<string, unknown> = { quality, updatedAt: new Date() };
  if (tracker.usage.calls || tracker.usage.cacheHits) $set.usage = addUsage(c.usage ?? emptyUsage(), tracker.usage);
  await GeneratedContent.updateOne({ _id: contentId }, { $set });
  // Re-checking moves a document that was waiting for review back through quality_checked; approved/archived content is only annotated.
  if (['content_generated', 'needs_revision', 'rejected'].includes(c.status)) {
    if (c.status !== 'content_generated') await transition(contentId, 'content_generated', actor, 'Re-checked');
    await transition(contentId, 'quality_checked', actor, `Quality ${quality.status} (${quality.score}/100)`);
    await transition(contentId, 'pending_review', actor, 'Ready for human review');
  } else if (c.status === 'quality_checked') {
    await transition(contentId, 'pending_review', actor, 'Ready for human review');
  }
  return { contentId, version: c.version, quality, usage: tracker.usage };
}

export async function approveContent(contentId: string, actor: string, opts: { notes?: string | null; overrideQuality?: boolean }, projectId?: string) {
  const c = await mustContent(contentId, projectId);
  assertTransition(c.status, 'approved');
  if (!c.quality) throw new AppError(409, 'QUALITY_NOT_CHECKED', 'Run the quality check before approving');
  if (c.quality.status === 'failed' && !opts.overrideQuality) {
    throw new AppError(409, 'QUALITY_FAILED', 'The quality check found blocking issues. Fix them, or send "overrideQuality": true with notes explaining the decision.', { issues: c.quality.issues.filter((i: any) => ['critical', 'high'].includes(i.severity)).slice(0, 10) });
  }
  if (c.quality.status === 'failed' && !opts.notes) throw new ValidationError('"notes" are required when overriding a failed quality check');
  await transition(contentId, 'approved', actor, opts.notes ?? null, { approvedAt: new Date(), approvedBy: actor, reviewNotes: opts.notes ?? null });
  // Approval pins the exact version that was approved.
  await GeneratedContent.updateOne({ _id: contentId }, { $set: { 'quality.approvedVersion': c.version } });
  return getContent(contentId);
}

export async function rejectContent(contentId: string, actor: string, notes: string, projectId?: string) {
  const c = await mustContent(contentId, projectId);
  assertTransition(c.status, 'rejected');
  await transition(contentId, 'rejected', actor, notes, { reviewNotes: sanitizeText(notes), approvedAt: null, approvedBy: null });
  return getContent(contentId);
}

export async function requestContentRevision(contentId: string, actor: string, notes: string, projectId?: string) {
  const c = await mustContent(contentId, projectId);
  assertTransition(c.status, 'needs_revision');
  await transition(contentId, 'needs_revision', actor, notes, { reviewNotes: sanitizeText(notes), approvedAt: null, approvedBy: null });
  return getContent(contentId);
}

export async function archiveContent(contentId: string, actor: string, projectId?: string) {
  const c = await mustContent(contentId, projectId);
  assertTransition(c.status, 'archived');
  await transition(contentId, 'archived', actor, 'Archived');
  return getContent(contentId);
}

