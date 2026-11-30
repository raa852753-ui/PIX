// Vercel entry for the Pix API.
//
// The Cloudflare Worker on Freebuff Sites owns the API, the dashboard password
// and the D1 data. This forwards every /api/* request to it, so the Vercel
// deployment is a complete site (create a link, pay through the checkout page,
// log in to the dashboard) instead of static pages only.
//
// The Worker only accepts state-changing requests whose Origin matches its own
// host, so the Origin header is rewritten to the Worker's origin; the same
// cross-site promise is enforced here against the Vercel host instead.

const UPSTREAM = 'https://pix-generator-bx5brj.freebuff.site';

const SKIP_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'accept-encoding',
  'origin',
  'referer'
]);

function readBody(req) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    req.on('data', function (chunk) { chunks.push(chunk); });
    req.on('end', function () { resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(data));
}

module.exports = async function handler(req, res) {
  const host = req.headers.host || '';
  const origin = req.headers.origin;

  if (origin) {
    let sameSite = false;
    try {
      sameSite = new URL(origin).host === host;
    } catch (err) {
      sameSite = false;
    }
    if (!sameSite) return sendJson(res, 403, { error: 'forbidden_origin' });
  }

  const headers = {};
  Object.keys(req.headers).forEach(function (key) {
    if (SKIP_HEADERS.has(key) || key.indexOf('x-vercel-') === 0) return;
    const value = req.headers[key];
    headers[key] = Array.isArray(value) ? value.join(', ') : value;
  });
  headers.origin = UPSTREAM;
  headers['x-forwarded-host'] = host;
  headers['x-forwarded-proto'] = 'https';

  let body;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    body = await readBody(req);
    if (!headers['content-type']) headers['content-type'] = 'application/octet-stream';
  }

  let upstream;
  try {
    upstream = await fetch(UPSTREAM + req.url, {
      method: req.method,
      headers: headers,
      body: body,
      redirect: 'manual'
    });
  } catch (err) {
    console.error('api proxy error:', (err && err.stack) || String(err));
    return sendJson(res, 502, { error: 'upstream_unreachable' });
  }

  res.statusCode = upstream.status;
  upstream.headers.forEach(function (value, key) {
    if (key === 'content-length' || key === 'content-encoding' || key === 'transfer-encoding') return;
    if (key === 'connection' || key === 'set-cookie') return;
    res.setHeader(key, value);
  });

  const cookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
  if (cookies.length) res.setHeader('set-cookie', cookies);

  const buffer = Buffer.from(await upstream.arrayBuffer());
  res.end(buffer);
};
