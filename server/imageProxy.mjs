import dns from 'node:dns/promises';
import net from 'node:net';

const MAX_REDIRECTS = 3;
const MAX_BYTES = 25 * 1024 * 1024; // 25 MB
const FETCH_TIMEOUT_MS = 12_000;

const ALLOWED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
  'image/bmp',
]);

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateIp(ip) {
  const normalized = ip.trim().toLowerCase();
  const family = net.isIP(normalized);
  if (family === 4) {
    return isPrivateIpv4(normalized);
  }
  if (family === 6) {
    if (normalized === '::' || normalized === '::1') return true;
    // IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or ::ffff:7f00:1
    if (normalized.startsWith('::ffff:')) {
      const tail = normalized.slice(7);
      if (net.isIP(tail) === 4) {
        return isPrivateIpv4(tail);
      }
      return true;
    }
    // Unique local (fc00::/7) and link-local (fe80::/10) and multicast (ff00::/8)
    const firstHextet = parseInt(normalized.split(':')[0] || '0', 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    if ((firstHextet & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

export async function validatePublicImageUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw Object.assign(new Error('Invalid URL format.'), { statusCode: 400 });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw Object.assign(new Error('Only http and https URLs are supported.'), { statusCode: 400 });
  }

  if (parsed.username || parsed.password) {
    throw Object.assign(new Error('URLs with embedded credentials are not allowed.'), { statusCode: 400 });
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    throw Object.assign(new Error('Local or internal hostnames are not permitted.'), { statusCode: 403 });
  }

  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw Object.assign(new Error('Private or reserved IP addresses are not permitted.'), { statusCode: 403 });
    }
    return parsed;
  }

  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw Object.assign(new Error('Could not resolve host for that image URL.'), { statusCode: 502 });
  }

  if (!addresses || addresses.length === 0) {
    throw Object.assign(new Error('No DNS records found for image host.'), { statusCode: 502 });
  }

  for (const record of addresses) {
    if (isPrivateIp(record.address)) {
      throw Object.assign(new Error('Target host resolves to a restricted network address.'), { statusCode: 403 });
    }
  }

  return parsed;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

export async function handleImageProxy(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  const reqUrl = new URL(req.url || '/', 'http://localhost');
  const targetParam = reqUrl.searchParams.get('url');
  if (!targetParam || targetParam.length > 2048) {
    sendJson(res, 400, { error: 'Missing or invalid url parameter.' });
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    let currentUrl = await validatePublicImageUrl(targetParam);
    let upstream = null;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      upstream = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Foveator-Optical-Proxy/1.0 (+https://github.com/SiaFahim/foveator)',
          Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
        },
      });

      if (upstream.status >= 300 && upstream.status < 400) {
        const location = upstream.headers.get('location');
        if (!location || hop === MAX_REDIRECTS) {
          throw Object.assign(new Error('Too many redirects while fetching image.'), { statusCode: 502 });
        }
        const resolved = new URL(location, currentUrl);
        currentUrl = await validatePublicImageUrl(resolved.toString());
        continue;
      }
      break;
    }

    if (!upstream || !upstream.ok) {
      sendJson(res, 502, {
        error: `Upstream server returned status ${upstream ? upstream.status : 'unknown'}.`,
      });
      return;
    }

    const rawContentType = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_TYPES.has(rawContentType)) {
      sendJson(res, 415, {
        error: `Unsupported content type (${rawContentType || 'unknown'}). Provide a direct link to a JPG, PNG, WebP, or AVIF image.`,
      });
      return;
    }

    const contentLengthHeader = upstream.headers.get('content-length');
    if (contentLengthHeader && Number(contentLengthHeader) > MAX_BYTES) {
      sendJson(res, 413, { error: 'Image exceeds the 25 MB limit.' });
      return;
    }

    const chunks = [];
    let totalBytes = 0;
    const reader = upstream.body?.getReader();
    if (!reader) {
      sendJson(res, 502, { error: 'Empty response from image server.' });
      return;
    }

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BYTES) {
        controller.abort();
        sendJson(res, 413, { error: 'Image exceeds the 25 MB limit.' });
        return;
      }
      chunks.push(value);
    }

    const buffer = Buffer.concat(chunks, totalBytes);
    res.writeHead(200, {
      'Content-Type': rawContentType,
      'Content-Length': String(buffer.byteLength),
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(buffer);
    }
  } catch (err) {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (err?.name === 'AbortError') {
      sendJson(res, 504, { error: 'Timed out while downloading image.' });
      return;
    }
    const status = typeof err?.statusCode === 'number' ? err.statusCode : 502;
    sendJson(res, status, { error: err?.message || 'Unable to load remote image.' });
  } finally {
    clearTimeout(timeout);
  }
}
