import dns from 'node:dns';
import net from 'node:net';
import { config } from '../../../config';
import { UnsafeUrlError } from '../../../shared/errors';

const blocked = new net.BlockList();
for (const [net4, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net4, prefix, 'ipv4');
}
for (const [net6, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  // 64:ff9b::/96 (NAT64, RFC 6052) is handled in isPrivateIp: the embedded IPv4 address decides. Local-use NAT64 is blocked.
  ['64:ff9b:1::', 48],
  ['2001:db8::', 32],
] as const) {
  blocked.addSubnet(net6, prefix, 'ipv6');
}

/** Expands an IPv6 literal (including "::" and a dotted-IPv4 suffix) to 16 bytes, or null if it is not valid IPv6. */
function ipv6Bytes(addr: string): number[] | null {
  if (net.isIP(addr) !== 6) return null;
  let a = addr.toLowerCase();
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (dotted) {
    const o = dotted[2]!.split('.').map(Number);
    a = `${dotted[1]}${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`;
  }
  const [head, tail] = a.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail ? tail.split(':') : [];
  const groups = a.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  if (groups.length !== 8) return null;
  return groups.flatMap((g) => {
    const n = Number.parseInt(g || '0', 16);
    return [(n >> 8) & 255, n & 255];
  });
}

/**
 * Returns true when the IP is not publicly routable. Handles IPv4-mapped IPv6 addresses and NAT64 (64:ff9b::/96): a NAT64
 * address is only as safe as the IPv4 address it embeds, so networks that use DNS64 can still reach public sites while
 * private, loopback and cloud-metadata addresses stay blocked in either notation.
 */
export function isPrivateIp(ip: string): boolean {
  let addr = ip.replace(/^\[|\]$/g, '').split('%')[0];
  const bytes = ipv6Bytes(addr);
  if (bytes && bytes.slice(0, 12).join(',') === '0,100,255,155,0,0,0,0,0,0,0,0') return isPrivateIp(bytes.slice(12).join('.'));
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr);
  if (mapped) addr = mapped[1];
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(addr);
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16);
    const lo = parseInt(hexMapped[2], 16);
    addr = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  const family = net.isIP(addr);
  if (family === 0) return true; // unparseable: fail closed
  return blocked.check(addr, family === 4 ? 'ipv4' : 'ipv6');
}

/** Static checks (protocol, port, IP literal). No DNS. */
export function assertSafeUrlSync(url: URL): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError(`Protocol not allowed: ${url.protocol}`);
  }
  if (url.username || url.password) throw new UnsafeUrlError('URLs with credentials are not allowed');
  if (config.security.allowPrivateNetworks) return;

  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!config.security.allowedPorts.includes(port)) throw new UnsafeUrlError(`Port not allowed: ${port}`);

  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new UnsafeUrlError(`Host not allowed: ${host}`);
  }
  if (net.isIP(host) && isPrivateIp(host)) throw new UnsafeUrlError(`Private IP not allowed: ${host}`);
}

/** Static checks plus a DNS resolution check (early rejection; the connect-time lookup below is authoritative). */
export async function assertSafeUrl(urlStr: string | URL): Promise<URL> {
  let url: URL;
  try {
    url = typeof urlStr === 'string' ? new URL(urlStr) : urlStr;
  } catch {
    throw new UnsafeUrlError('Invalid URL');
  }
  assertSafeUrlSync(url);
  if (config.security.allowPrivateNetworks) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!net.isIP(host)) {
    let addrs: dns.LookupAddress[];
    try {
      addrs = await dns.promises.lookup(host, { all: true, verbatim: true });
    } catch {
      throw new UnsafeUrlError(`DNS resolution failed for ${host}`);
    }
    const bad = addrs.find((a) => isPrivateIp(a.address));
    if (bad) throw new UnsafeUrlError(`Host ${host} resolves to a private address (${bad.address})`);
  }
  return url;
}

/**
 * DNS lookup function for http(s).request({ lookup }). Validation happens at connect time on the exact
 * addresses the socket will use, so a DNS-rebinding answer between check and connect cannot bypass it.
 */
export function safeLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: any, family?: number) => void,
): void {
  dns.lookup(hostname, { ...options, all: true, verbatim: true }, (err, addrs) => {
    if (err) return callback(err, '', 0);
    const list = addrs as dns.LookupAddress[];
    if (!config.security.allowPrivateNetworks) {
      const bad = list.find((a) => isPrivateIp(a.address));
      if (bad) {
        return callback(new UnsafeUrlError(`Host ${hostname} resolves to a private address (${bad.address})`) as any, '', 0);
      }
    }
    if (options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}
