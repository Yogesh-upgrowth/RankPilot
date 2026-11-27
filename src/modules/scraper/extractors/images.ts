import type { CheerioAPI } from 'cheerio';
import type { ImageData } from '../types';
import { parseHttpUrl } from '../utils/url';

const FORMATS: Record<string, string> = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', webp: 'webp', avif: 'avif', svg: 'svg', bmp: 'bmp', ico: 'ico' };

function formatOf(url: string | null): string | null {
  if (!url) return null;
  const u = parseHttpUrl(url);
  const ext = u?.pathname.split('.').pop()?.toLowerCase();
  if (ext && FORMATS[ext]) return FORMATS[ext];
  const fmt = u?.searchParams.get('format') ?? u?.searchParams.get('fm');
  return fmt && FORMATS[fmt.toLowerCase()] ? FORMATS[fmt.toLowerCase()] : null;
}

function parseSrcset(value: string | undefined, base: string): ImageData['srcset'] {
  if (!value) return [];
  return value
    .split(/,\s+|,(?=\S+\s+\d)/)
    .map((part) => part.trim().split(/\s+/))
    .filter((p) => p[0])
    .flatMap(([url, descriptor]): ImageData['srcset'] => {
      const abs = parseHttpUrl(url, base)?.toString();
      return abs ? [{ url: abs, descriptor: descriptor ?? null }] : [];
    });
}

const dim = (v: string | undefined) => {
  const n = v ? Number.parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? n : null;
};

export function extractImages($: CheerioAPI, base: string): ImageData[] {
  const out: ImageData[] = [];
  $('img').each((_, el) => {
    const $el = $(el);
    const rawSrc = $el.attr('src')?.trim();
    const dataSrcRaw = ($el.attr('data-src') ?? $el.attr('data-lazy-src') ?? $el.attr('data-original'))?.trim();
    const isPlaceholder = !rawSrc || rawSrc.startsWith('data:');
    const chosen = isPlaceholder ? dataSrcRaw : rawSrc;
    const src = chosen ? (parseHttpUrl(chosen, base)?.toString() ?? null) : null;
    const dataSrc = dataSrcRaw ? (parseHttpUrl(dataSrcRaw, base)?.toString() ?? null) : null;

    const srcset = parseSrcset($el.attr('srcset') ?? $el.attr('data-srcset'), base);
    const inPicture = $el.parent().is('picture');
    if (inPicture) {
      $el
        .parent()
        .children('source')
        .each((__, s) => {
          srcset.push(...parseSrcset($(s).attr('srcset'), base));
        });
    }

    const resolvedSrc = src ?? srcset[0]?.url ?? null;
    if (!resolvedSrc) return;

    out.push({
      src: resolvedSrc,
      alt: $el.attr('alt') ?? null,
      hasAltAttribute: $el.attr('alt') !== undefined,
      title: $el.attr('title') ?? null,
      width: dim($el.attr('width')),
      height: dim($el.attr('height')),
      loading: $el.attr('loading') ?? null,
      format: formatOf(resolvedSrc) ?? formatOf(srcset[0]?.url ?? null),
      dataSrc,
      srcset,
      inPicture,
    });
  });
  return out;
}
