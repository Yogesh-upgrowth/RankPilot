import crypto from 'node:crypto';
import { config } from '../../../config';
import { AppError } from '../../../shared/errors';

/**
 * AES-256-GCM for the stored refresh token. The key comes from GSC_ENCRYPTION_KEY, or is derived from GOOGLE_CLIENT_SECRET
 * (so changing the client secret means connecting again). Without either, nothing is stored.
 */
function key(): Buffer {
  const g = config.research.google;
  const material = g.encryptionKey ?? g.clientSecret;
  if (!material) throw new AppError(503, 'GSC_NOT_CONFIGURED', 'Set GOOGLE_CLIENT_SECRET (or GSC_ENCRYPTION_KEY) before connecting Search Console');
  return crypto.createHash('sha256').update(`rankpilot-gsc-token:${material}`).digest();
}

export function encryptToken(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

export function decryptToken(stored: string): string {
  try {
    const [iv, tag, enc] = stored.split('.').map((p) => Buffer.from(p, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', key(), iv!);
    d.setAuthTag(tag!);
    return Buffer.concat([d.update(enc!), d.final()]).toString('utf8');
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError(409, 'GSC_TOKEN_UNREADABLE', 'The stored Search Console authorisation cannot be read (the client secret or encryption key changed). Connect Search Console again.');
  }
}
