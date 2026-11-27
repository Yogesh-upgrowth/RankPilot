import { AppError, NotFoundError } from '../../../shared/errors';
import { BrandVoice, ContentBrief, ContentStrategy, GeneratedContent } from '../models';
import { sanitizeText } from '../utils/text';
import { mustProject, oid, toVoiceProfile } from './context';

const clean = (v: any) => {
  if (typeof v === 'string') return sanitizeText(v);
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? sanitizeText(x) : x));
  return v;
};
const cleanBody = (b: Record<string, any>) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, clean(v)]));

export async function createBrandVoice(body: Record<string, any>) {
  await mustProject(body.projectId);
  try {
    const d = await BrandVoice.create({ ...cleanBody(body), projectId: oid(body.projectId) });
    return toVoiceProfile(d.toObject());
  } catch (err: any) {
    if (err?.code === 11000) throw new AppError(409, 'DUPLICATE_BRAND_VOICE', `A brand voice named "${body.name}" already exists for this project`);
    throw err;
  }
}

export async function listBrandVoices(projectId: string) {
  const docs = await BrandVoice.find({ projectId: oid(projectId) }).sort({ name: 1 }).lean();
  return { items: docs.map(toVoiceProfile), total: docs.length };
}

export async function getBrandVoice(projectId: string, id: string) {
  const d = await BrandVoice.findOne({ _id: id, projectId: oid(projectId) }).lean();
  if (!d) throw new NotFoundError('Brand voice');
  return toVoiceProfile(d);
}

export async function updateBrandVoice(projectId: string, id: string, patch: Record<string, any>) {
  const { projectId: _ignore, ...rest } = patch;
  try {
    const d = await BrandVoice.findOneAndUpdate({ _id: id, projectId: oid(projectId) }, { $set: { ...cleanBody(rest), updatedAt: new Date() } }, { new: true }).lean();
    if (!d) throw new NotFoundError('Brand voice');
    return toVoiceProfile(d);
  } catch (err: any) {
    if (err?.code === 11000) throw new AppError(409, 'DUPLICATE_BRAND_VOICE', 'Another brand voice with that name already exists for this project');
    throw err;
  }
}

/** A voice that active strategies, briefs or content still point to is not deleted (archive those first). */
export async function deleteBrandVoice(projectId: string, id: string) {
  const exists = await BrandVoice.exists({ _id: id, projectId: oid(projectId) });
  if (!exists) throw new NotFoundError('Brand voice');
  const [briefs, contents, strategies] = await Promise.all([
    ContentBrief.countDocuments({ brandVoiceId: oid(id), status: { $nin: ['archived', 'rejected'] } }),
    GeneratedContent.countDocuments({ 'targeting.brandVoiceId': id, status: { $nin: ['archived', 'rejected'] } }),
    ContentStrategy.countDocuments({ brandVoiceId: oid(id), status: { $ne: 'archived' } }),
  ]);
  if (briefs + contents + strategies > 0) {
    throw new AppError(409, 'BRAND_VOICE_IN_USE', `This brand voice is still used by ${briefs} brief(s), ${contents} content item(s) and ${strategies} strateg${strategies === 1 ? 'y' : 'ies'}; archive or reassign them first`, { briefs, contents, strategies });
  }
  await BrandVoice.deleteOne({ _id: id });
  return { deleted: true, id };
}
