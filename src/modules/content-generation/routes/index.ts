import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import '../services/jobRunner'; // registers the job runner used by inline dispatch
import {
  approveBody,
  brandVoiceIdParam,
  briefIdParam,
  compareQuery,
  contentIdParam,
  createBrandVoiceBody,
  createBriefBody,
  createOutlineBody,
  createStrategyBody,
  generateBody,
  jobIdParam,
  notesBody,
  patchBriefBody,
  patchContentBody,
  patchOutlineBody,
  patchStrategyBody,
  projectQuery,
  qualityCheckBody,
  refreshAnalyzeBody,
  refreshIdParam,
  regenerateBody,
  regenerateSectionBody,
  restoreBody,
  scopeQuery,
  sectionParams,
  strategyIdParam,
  updateBrandVoiceBody,
  versionParams,
} from '../validators';

export const contentRouter = Router();

// Authentication (when API_KEYS is set) and rate limiting apply to every content route, as for research.
contentRouter.use(requireApiKey);
contentRouter.use(rateLimit());

const scoped = validate(scopeQuery, 'query');

// ---- meta / jobs
contentRouter.get('/providers', asyncHandler(c.providers));
contentRouter.get('/jobs/:jobId', validate(jobIdParam, 'params'), scoped, asyncHandler(c.jobStatus));
contentRouter.post('/jobs/:jobId/cancel', validate(jobIdParam, 'params'), asyncHandler(c.cancelJob));

// ---- strategy
contentRouter.post('/strategies', validate(createStrategyBody), asyncHandler(c.createStrategy));
contentRouter.get('/strategies/:strategyId', validate(strategyIdParam, 'params'), scoped, asyncHandler(c.getStrategy));
contentRouter.patch('/strategies/:strategyId', validate(strategyIdParam, 'params'), scoped, validate(patchStrategyBody), asyncHandler(c.patchStrategy));

// ---- briefs and outlines
contentRouter.post('/briefs', validate(createBriefBody), asyncHandler(c.createBrief));
contentRouter.get('/briefs/:briefId', validate(briefIdParam, 'params'), scoped, asyncHandler(c.getBrief));
contentRouter.patch('/briefs/:briefId', validate(briefIdParam, 'params'), scoped, validate(patchBriefBody), asyncHandler(c.patchBrief));
contentRouter.post('/briefs/:briefId/approve', validate(briefIdParam, 'params'), scoped, asyncHandler(c.approveBrief));
contentRouter.post('/briefs/:briefId/request-revision', validate(briefIdParam, 'params'), scoped, validate(notesBody), asyncHandler(c.requestBriefRevision));
contentRouter.post('/briefs/:briefId/regenerate', validate(briefIdParam, 'params'), scoped, asyncHandler(c.regenerateBrief));
contentRouter.post('/briefs/:briefId/outline', validate(briefIdParam, 'params'), scoped, validate(createOutlineBody), asyncHandler(c.createOutline));
contentRouter.patch('/briefs/:briefId/outline', validate(briefIdParam, 'params'), scoped, validate(patchOutlineBody), asyncHandler(c.patchOutline));
contentRouter.post('/briefs/:briefId/outline/approve', validate(briefIdParam, 'params'), scoped, asyncHandler(c.approveOutline));

// ---- generation
contentRouter.post('/generate', validate(generateBody), asyncHandler(c.generate));

// ---- brand voices (declared before /:contentId so the literal path wins)
contentRouter.post('/brand-voices', validate(createBrandVoiceBody), asyncHandler(c.createBrandVoice));
contentRouter.get('/brand-voices', validate(projectQuery, 'query'), asyncHandler(c.listBrandVoices));
contentRouter.get('/brand-voices/:brandVoiceId', validate(brandVoiceIdParam, 'params'), validate(projectQuery, 'query'), asyncHandler(c.getBrandVoice));
contentRouter.patch('/brand-voices/:brandVoiceId', validate(brandVoiceIdParam, 'params'), validate(projectQuery, 'query'), validate(updateBrandVoiceBody), asyncHandler(c.updateBrandVoice));
contentRouter.delete('/brand-voices/:brandVoiceId', validate(brandVoiceIdParam, 'params'), validate(projectQuery, 'query'), asyncHandler(c.deleteBrandVoice));

// ---- refresh
contentRouter.post('/refresh/analyze', validate(refreshAnalyzeBody), asyncHandler(c.analyzeRefresh));
contentRouter.get('/refresh/:refreshId', validate(refreshIdParam, 'params'), scoped, asyncHandler(c.getRefresh));

// ---- content documents
contentRouter.get('/:contentId', validate(contentIdParam, 'params'), scoped, asyncHandler(c.getContent));
contentRouter.get('/:contentId/contract', validate(contentIdParam, 'params'), scoped, asyncHandler(c.getContract));
contentRouter.patch('/:contentId', validate(contentIdParam, 'params'), scoped, validate(patchContentBody), asyncHandler(c.patchContent));
contentRouter.post('/:contentId/regenerate', validate(contentIdParam, 'params'), scoped, validate(regenerateBody), asyncHandler(c.regenerate));
contentRouter.post('/:contentId/sections/:sectionId/regenerate', validate(sectionParams, 'params'), scoped, validate(regenerateSectionBody), asyncHandler(c.regenerateSection));

contentRouter.post('/:contentId/quality-check', validate(contentIdParam, 'params'), scoped, validate(qualityCheckBody), asyncHandler(c.qualityCheck));
contentRouter.get('/:contentId/quality-report', validate(contentIdParam, 'params'), scoped, asyncHandler(c.qualityReport));

contentRouter.post('/:contentId/approve', validate(contentIdParam, 'params'), scoped, validate(approveBody), asyncHandler(c.approve));
contentRouter.post('/:contentId/reject', validate(contentIdParam, 'params'), scoped, validate(notesBody), asyncHandler(c.reject));
contentRouter.post('/:contentId/request-revision', validate(contentIdParam, 'params'), scoped, validate(notesBody), asyncHandler(c.requestRevision));
contentRouter.post('/:contentId/archive', validate(contentIdParam, 'params'), scoped, asyncHandler(c.archive));

contentRouter.get('/:contentId/versions', validate(contentIdParam, 'params'), scoped, asyncHandler(c.listVersions));
contentRouter.get('/:contentId/versions/compare', validate(contentIdParam, 'params'), validate(compareQuery, 'query'), asyncHandler(c.compareVersions));
contentRouter.get('/:contentId/versions/:versionId', validate(versionParams, 'params'), scoped, asyncHandler(c.getVersion));
contentRouter.post('/:contentId/versions/:versionId/restore', validate(versionParams, 'params'), scoped, validate(restoreBody), asyncHandler(c.restoreVersion));
