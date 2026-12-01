// Cloudflare Worker for the Pix payment-links site.
//
// Static pages come from env.ASSETS; the API below creates a Pix charge on the
// PSP (Mercado Pago), stores it in D1, and closes the link as soon as the PSP
// webhook reports the payment as approved. Payment links look like
// /checkout/pl_xxxxxxxxxxxxxxxxxxxxxxxx and are rendered by the static page,
// which reads its state from GET /api/links/:id.

const LINK_ID = /^pl_[a-f0-9]{24}$/;
// The token is base64url of the charge details, so a long receiver name or
// description makes it longer than 200 characters; the page itself reads the
// token client-side, so only the format matters here.
const CHECKOUT_PATH = /^\/checkout\/([^/.]{1,800})\/?$/;

// Mercado Pago accepts date_of_expiration between 30 minutes and 30 days.
const ALLOWED_MINUTES = [30, 60, 360, 1440, 4320];
// Key links without an expiry are stored with this far-future date so the
// dashboard never counts them as expired.
const NEVER_EXPIRES_AT = 253402300799000;
// A key link carries its own expiry; anything far beyond the generator's
// three-day maximum is a forged token.
const MAX_KEY_LINK_LIFETIME_MS = 40 * 24 * 3600 * 1000;
const DEFAULT_MINUTES = 30;
const MAX_AMOUNT = 100000;
const SYNC_INTERVAL_MS = 4000;

// Dashboard gate: the secret lives in the DASHBOARD_TOKEN binding. Without it
// the link list stays closed instead of falling back to "open to everyone".
const DASH_COOKIE = 'pix_dash';
const DASH_SESSION_SECONDS = 7 * 24 * 3600;
const MIN_DASH_TOKEN_LENGTH = 8;

const MP_API = 'https://api.mercadopago.com';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(request, env, url);
      const checkout = url.pathname.match(CHECKOUT_PATH);
      if (checkout) {
        const page = new URL('/checkout/', url.origin);
        return env.ASSETS.fetch(new Request(page.toString(), request));
      }
      return env.ASSETS.fetch(request);
    } catch (err) {
      console.error('worker error:', (err && err.stack) || String(err));
      return json({ error: 'internal_error' }, 500);
    }
  }
};

// ---------------------------------------------------------------- helpers

function json(data, status = 200, extra) {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  if (extra) Object.assign(headers, extra);
  return new Response(JSON.stringify(data), { status, headers });
}

function randomHex(bytes) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

function pspMode(env) {
  if (env.MOCK_PSP === '1') return 'mock';
  return env.MP_ACCESS_TOKEN ? 'mercadopago' : 'unconfigured';
}

function appOrigin(env, url) {
  const configured = env.APP_ORIGIN;
  if (configured && /^https?:\/\//.test(configured)) return configured.replace(/\/+$/, '');
  return url.origin;
}

function sameOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true; // same-origin fetches may omit it; browsers send it cross-site
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch (err) {
    return false;
  }
}

// Mercado Pago expects an ISO 8601 timestamp with the Brazilian offset.
function brISO(ms) {
  const d = new Date(ms - 3 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return (
    d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
    'T' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds()) +
    '.000-03:00'
  );
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------------------------------------------------------------- storage

let schemaReady = false;

async function ensureSchema(env) {
  if (!env.DB) throw new Error('D1 binding DB is not configured');
  if (schemaReady) return;
  await env.DB.batch([
    env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS payment_links (' +
        'id TEXT PRIMARY KEY, ' +
        'amount_cents INTEGER NOT NULL, ' +
        'description TEXT NOT NULL DEFAULT \'\', ' +
        'payer_email TEXT NOT NULL DEFAULT \'\', ' +
        'status TEXT NOT NULL DEFAULT \'pending\', ' +
        'created_at INTEGER NOT NULL, ' +
        'expires_at INTEGER NOT NULL, ' +
        'paid_at INTEGER, ' +
        'provider TEXT NOT NULL DEFAULT \'\', ' +
        'provider_payment_id TEXT, ' +
        'provider_status TEXT, ' +
        'qr_code TEXT, ' +
        'qr_code_base64 TEXT, ' +
        'ticket_url TEXT, ' +
        'checkout_token TEXT, ' +
        'last_synced_at INTEGER NOT NULL DEFAULT 0)'
    ),
    env.DB.prepare(
      'CREATE INDEX IF NOT EXISTS idx_payment_links_provider ON payment_links (provider_payment_id)'
    )
  ]);

  // Own-Pix-key links keep their checkout token so the dashboard can reopen
  // them; older databases get the column added here.
  const columns = await env.DB.prepare('PRAGMA table_info(payment_links)').all();
  const hasToken = (columns.results || []).some((column) => column.name === 'checkout_token');
  if (!hasToken) {
    await env.DB.prepare('ALTER TABLE payment_links ADD COLUMN checkout_token TEXT').run();
  }

  schemaReady = true;
}

// ---------------------------------------------------------------- API

async function handleApi(request, env, url) {
  const path = url.pathname;

  if (path === '/api/health') {
    return json({ ok: true, psp: pspMode(env), db: Boolean(env.DB) });
  }

  if (path === '/api/links' && request.method === 'POST') {
    return createLink(request, env, url);
  }

  if (path === '/api/links' && request.method === 'GET') {
    return listLinks(request, env, url);
  }

  if (path === '/api/key-links' && request.method === 'POST') {
    return createKeyLink(request, env, url);
  }

  if (path === '/api/dashboard/session' && request.method === 'POST') {
    return dashboardLogin(request, env, url);
  }

  if (path === '/api/dashboard/session' && request.method === 'DELETE') {
    return dashboardLogout(request, env, url);
  }

  const linkMatch = path.match(/^\/api\/links\/([^/]+)$/);
  if (linkMatch && request.method === 'GET') {
    return getLink(env, linkMatch[1]);
  }

  if (path === '/api/webhooks/mercadopago' && request.method === 'POST') {
    return mercadopagoWebhook(request, env, url);
  }

  // Local tests only: pretend the buyer paid, without a PSP round-trip.
  const testPay = path.match(/^\/api\/_test\/pay\/([^/]+)$/);
  if (testPay && request.method === 'POST') {
    if (pspMode(env) !== 'mock') return json({ error: 'not_found' }, 404);
    await ensureSchema(env);
    const row = await env.DB.prepare('SELECT id FROM payment_links WHERE id = ?').bind(testPay[1]).first();
    if (!row) return json({ error: 'not_found' }, 404);
    await markPaid(env, { externalReference: row.id, providerStatus: 'approved' });
    return json({ ok: true });
  }

  return json({ error: 'not_found' }, 404);
}

async function createLink(request, env, url) {
  const mode = pspMode(env);
  if (mode === 'unconfigured') return json({ error: 'psp_not_configured' }, 503);
  if (!sameOrigin(request)) return json({ error: 'forbidden_origin' }, 403);

  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > 4096) return json({ error: 'payload_too_large' }, 413);

  let body;
  try {
    body = await request.json();
  } catch (err) {
    return json({ error: 'invalid_json' }, 400);
  }

  const amount = Number(body && body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) {
    return json({ error: 'invalid_amount' }, 400);
  }
  const amountCents = Math.round(amount * 100);

  let minutes = Number(body.minutes);
  if (!ALLOWED_MINUTES.includes(minutes)) minutes = DEFAULT_MINUTES;

  const description = String(body.description || '').trim().slice(0, 90) || 'Pagamento Pix';

  let email = String(body.payerEmail || '').trim().slice(0, 120);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'invalid_email' }, 400);
  if (!email) email = env.DEFAULT_PAYER_EMAIL || 'cliente@exemplo.com';

  await ensureSchema(env);

  const id = 'pl_' + randomHex(12);
  const now = Date.now();
  const expiresAt = now + minutes * 60000;

  await env.DB.prepare(
    'INSERT INTO payment_links (id, amount_cents, description, payer_email, status, created_at, expires_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).bind(id, amountCents, description, email, 'pending', now, expiresAt).run();

  let payment;
  try {
    payment = await createPixPayment(env, {
      id,
      amountCents,
      description,
      email,
      expiresAt,
      origin: appOrigin(env, url)
    });
  } catch (err) {
    console.error('pix create failed:', (err && err.message) || String(err));
    await env.DB.prepare('DELETE FROM payment_links WHERE id = ?').bind(id).run();
    return json({ error: 'psp_error', message: String((err && err.message) || err) }, 502);
  }

  if (payment.status === 'approved') {
    await markPaid(env, {
      providerPaymentId: payment.paymentId,
      providerStatus: payment.status,
      externalReference: id
    });
  } else {
    await env.DB.prepare(
      'UPDATE payment_links SET provider = ?, provider_payment_id = ?, provider_status = ?, ' +
      'qr_code = ?, qr_code_base64 = ?, ticket_url = ?, last_synced_at = ? WHERE id = ?'
    ).bind(
      payment.provider,
      payment.paymentId,
      payment.status,
      payment.qrCode,
      payment.qrCodeBase64,
      payment.ticketUrl,
      Date.now(),
      id
    ).run();
  }

  return json(
    {
      id,
      url: appOrigin(env, url) + '/checkout/' + id,
      amount: amountCents / 100,
      expiresAt,
      status: payment.status === 'approved' ? 'paid' : 'pending'
    },
    201
  );
}

// Own-Pix-key links are built in the browser and carry the BR Code inside the
// URL, so there is no PSP to talk to. Recording them here puts them in the
// same dashboard as the Mercado Pago links, without a PSP round-trip.
async function createKeyLink(request, env, url) {
  if (!sameOrigin(request)) return json({ error: 'forbidden_origin' }, 403);

  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > 4096) return json({ error: 'payload_too_large' }, 413);

  let body;
  try {
    body = await request.json();
  } catch (err) {
    return json({ error: 'invalid_json' }, 400);
  }

  const token = String((body && body.token) || '');
  if (!token || token.length > 800 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    return json({ error: 'invalid_token' }, 400);
  }

  const data = decodeToken(token);
  if (!data || !data.key || !data.name || !data.city) {
    return json({ error: 'invalid_token' }, 400);
  }

  const amountCents = Math.round(data.amount * 100);
  if (!Number.isFinite(amountCents) || amountCents <= 0 || amountCents > MAX_AMOUNT * 100) {
    return json({ error: 'invalid_amount' }, 400);
  }

  const now = Date.now();
  if (data.expires > now + MAX_KEY_LINK_LIFETIME_MS) {
    return json({ error: 'invalid_token' }, 400);
  }

  await ensureSchema(env);

  const id = 'pl_' + randomHex(12);
  const expiresAt = data.expires > 0 ? data.expires : NEVER_EXPIRES_AT;
  const description = data.description.trim().slice(0, 90) || 'Pagamento Pix';

  await env.DB.prepare(
    'INSERT INTO payment_links (id, amount_cents, description, payer_email, status, created_at, expires_at, provider, checkout_token) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(id, amountCents, description, '', 'pending', now, expiresAt, 'pixkey', token).run();

  return json(
    {
      id,
      url: appOrigin(env, url) + '/checkout/' + token,
      amount: amountCents / 100,
      expiresAt,
      status: 'pending',
      kind: 'key'
    },
    201
  );
}

// Same shape as PixCode.encodeToken in public/pix.js: URL-safe base64 of the
// charge details. Decoded here only to validate and store the link.
function decodeToken(token) {
  try {
    const base = token.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base + '='.repeat((4 - (base.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    const raw = JSON.parse(new TextDecoder().decode(bytes));
    if (!raw || typeof raw !== 'object') return null;

    const amount = Number(raw.a);
    const expires = Number(raw.e);
    return {
      key: String(raw.k || ''),
      name: String(raw.n || ''),
      city: String(raw.c || ''),
      amount: Number.isFinite(amount) ? amount : 0,
      description: String(raw.d || ''),
      expires: Number.isFinite(expires) && expires > 0 ? expires : 0
    };
  } catch (err) {
    return null;
  }
}

// ---------------------------------------------------------------- dashboard gate

function dashToken(env) {
  const token = typeof env.DASHBOARD_TOKEN === 'string' ? env.DASHBOARD_TOKEN : '';
  return token.length >= MIN_DASH_TOKEN_LENGTH ? token : '';
}

function cookieValue(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) {
      return decodeURIComponent(part.slice(index + 1).trim());
    }
  }
  return '';
}

function sessionCookie(token, url, maxAge) {
  return (
    DASH_COOKIE + '=' + encodeURIComponent(token) +
    '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAge +
    (url.protocol === 'https:' ? '; Secure' : '')
  );
}

function dashboardAuthorized(request, env) {
  const token = dashToken(env);
  if (!token) return false;
  const given = cookieValue(request, DASH_COOKIE) || request.headers.get('x-dashboard-token') || '';
  return given.length === token.length && constantTimeEqual(given, token);
}

async function dashboardLogin(request, env, url) {
  const token = dashToken(env);
  if (!token) return json({ error: 'dashboard_not_configured' }, 503);
  if (!sameOrigin(request)) return json({ error: 'forbidden_origin' }, 403);

  const raw = await request.text();
  if (raw.length > 1024) return json({ error: 'payload_too_large' }, 413);

  let supplied = '';
  try {
    supplied = String((JSON.parse(raw) || {}).token || '');
  } catch (err) {
    supplied = '';
  }

  if (!supplied || !constantTimeEqual(supplied, token)) {
    return json({ error: 'unauthorized' }, 401);
  }

  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(token, url, DASH_SESSION_SECONDS) });
}

function dashboardLogout(request, env, url) {
  if (!sameOrigin(request)) return json({ error: 'forbidden_origin' }, 403);
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', url, 0) });
}

// Dashboard feed: the newest links, optionally filtered by status or by a
// substring of the id/description. Payer e-mail and PSP ids stay out of it.
async function listLinks(request, env, url) {
  if (!dashToken(env)) return json({ error: 'dashboard_not_configured' }, 503);
  if (!dashboardAuthorized(request, env)) return json({ error: 'unauthorized' }, 401);

  await ensureSchema(env);

  const params = url.searchParams;
  const query = String(params.get('q') || '').trim().slice(0, 80);
  const filter = String(params.get('status') || '').trim();
  const requestedLimit = Number(params.get('limit'));
  const limit = Number.isFinite(requestedLimit) && requestedLimit > 0 ? Math.min(Math.floor(requestedLimit), 200) : 50;
  const requestedOffset = Number(params.get('offset'));
  const offset = Number.isFinite(requestedOffset) && requestedOffset > 0 ? Math.floor(requestedOffset) : 0;
  const now = Date.now();

  const where = [];
  const binds = [];

  if (filter === 'pending') {
    where.push("status = 'pending' AND expires_at > ?");
    binds.push(now);
  } else if (filter === 'expired') {
    where.push("(status = 'expired' OR (status = 'pending' AND expires_at <= ?))");
    binds.push(now);
  } else if (filter === 'paid' || filter === 'cancelled') {
    where.push('status = ?');
    binds.push(filter);
  }

  // The search also drives the summary counts, so it is kept separately from
  // the status filter (which only narrows the page being read).
  let searchSql = '';
  let searchBinds = [];
  if (query) {
    // Escape LIKE wildcards so an id like pl_7426 matches literally.
    const like = '%' + query.replace(/[\\%_]/g, (ch) => '\\' + ch) + '%';
    searchSql = " WHERE (id LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')";
    searchBinds = [like, like];
    where.push("(id LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')");
    binds.push(like, like);
  }

  const filterSql = where.length ? ' WHERE ' + where.join(' AND ') : '';

  const matching = await env.DB.prepare('SELECT COUNT(*) AS total FROM payment_links' + filterSql)
    .bind(...binds)
    .first();

  const counts = await env.DB.prepare(
    'SELECT COUNT(*) AS total, ' +
      "SUM(CASE WHEN status = 'pending' AND expires_at > ? THEN 1 ELSE 0 END) AS pending, " +
      "SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS paid, " +
      "SUM(CASE WHEN status = 'expired' OR (status = 'pending' AND expires_at <= ?) THEN 1 ELSE 0 END) AS expired, " +
      "SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled " +
      'FROM payment_links' + searchSql
  ).bind(now, now, ...searchBinds).first();

  const { results } = await env.DB.prepare(
    'SELECT id, amount_cents, description, status, created_at, expires_at, paid_at, provider, checkout_token ' +
      'FROM payment_links' + filterSql +
      ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?'
  ).bind(...binds, limit, offset).all();

  return json({
    now,
    // The dashboard uses this to explain an empty list: without the PSP token
    // no link can be created, and "no links" would look like a broken panel.
    psp: pspMode(env),
    total: matching ? matching.total : 0,
    offset,
    limit,
    counts: {
      all: counts ? counts.total : 0,
      pending: (counts && counts.pending) || 0,
      paid: (counts && counts.paid) || 0,
      expired: (counts && counts.expired) || 0,
      cancelled: (counts && counts.cancelled) || 0
    },
    links: (results || []).map((row) => ({
      id: row.id,
      amount: row.amount_cents / 100,
      status: row.status === 'pending' && row.expires_at <= now ? 'expired' : row.status,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      paidAt: row.paid_at || null,
      description: row.description || '',
      // Key links carry the Pix code in their checkout URL, not in an id.
      kind: row.provider === 'pixkey' ? 'key' : 'psp',
      url: row.checkout_token ? '/checkout/' + row.checkout_token : '/checkout/' + row.id
    }))
  });
}

async function getLink(env, id) {
  if (!LINK_ID.test(id)) return json({ error: 'invalid_link' }, 400);
  await ensureSchema(env);

  let row = await env.DB.prepare('SELECT * FROM payment_links WHERE id = ?').bind(id).first();
  if (!row) return json({ error: 'not_found' }, 404);

  if (row.status === 'pending' && Date.now() >= row.expires_at) {
    await env.DB.prepare("UPDATE payment_links SET status = 'expired' WHERE id = ? AND status = 'pending'").bind(id).run();
    row.status = 'expired';
  } else if (row.status === 'pending' && pspMode(env) === 'mercadopago' && row.provider_payment_id) {
    if (Date.now() - (row.last_synced_at || 0) > SYNC_INTERVAL_MS) {
      try {
        const payment = await getPixPayment(env, row.provider_payment_id);
        row.last_synced_at = Date.now();
        if (payment.status === 'approved') {
          await markPaid(env, {
            providerPaymentId: row.provider_payment_id,
            providerStatus: payment.status,
            externalReference: row.id
          });
          row.status = 'paid';
          row.paid_at = row.paid_at || Date.now();
        } else if (['cancelled', 'rejected', 'refunded', 'charged_back'].includes(payment.status)) {
          await env.DB.prepare("UPDATE payment_links SET status = 'cancelled', provider_status = ? WHERE id = ? AND status = 'pending'")
            .bind(payment.status, id).run();
          row.status = 'cancelled';
          row.provider_status = payment.status;
        } else {
          await env.DB.prepare('UPDATE payment_links SET last_synced_at = ? WHERE id = ?').bind(Date.now(), id).run();
        }
      } catch (err) {
        console.error('pix sync failed:', (err && err.message) || String(err));
      }
    }
  }

  return json({
    id: row.id,
    status: row.status,
    amount: row.amount_cents / 100,
    expiresAt: row.expires_at,
    paidAt: row.paid_at || null,
    qrCode: row.status === 'pending' ? row.qr_code : null
  });
}

async function markPaid(env, { providerPaymentId, providerStatus, externalReference }) {
  const now = Date.now();

  if (providerPaymentId) {
    const res = await env.DB.prepare(
      "UPDATE payment_links SET status = 'paid', paid_at = ?, provider_status = ? " +
      "WHERE provider_payment_id = ? AND status = 'pending'"
    ).bind(now, providerStatus || 'approved', String(providerPaymentId)).run();
    if (res.meta && res.meta.changes) return;
  }

  if (externalReference && LINK_ID.test(externalReference)) {
    await env.DB.prepare(
      "UPDATE payment_links SET status = 'paid', paid_at = ?, provider_status = ?, " +
      "provider_payment_id = COALESCE(provider_payment_id, ?) WHERE id = ? AND status = 'pending'"
    ).bind(now, providerStatus || 'approved', providerPaymentId ? String(providerPaymentId) : null, externalReference).run();
  }
}

// ---------------------------------------------------------------- Mercado Pago

async function createPixPayment(env, link) {
  if (pspMode(env) === 'mock') {
    return {
      provider: 'mock',
      paymentId: 'mock_' + randomHex(8),
      status: 'pending',
      qrCode: '00020126580014BR.GOV.BCB.PIX0136mock-' + link.id + '5204000053039865802BR5913PIX MOCK6008BRASIL62070503***6304ABCD',
      qrCodeBase64: '',
      ticketUrl: ''
    };
  }

  const res = await fetch(MP_API + '/v1/payments', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + env.MP_ACCESS_TOKEN,
      'content-type': 'application/json',
      'x-idempotency-key': link.id
    },
    body: JSON.stringify({
      transaction_amount: link.amountCents / 100,
      description: link.description,
      payment_method_id: 'pix',
      external_reference: link.id,
      notification_url: link.origin + '/api/webhooks/mercadopago',
      date_of_expiration: brISO(link.expiresAt),
      payer: { email: link.email }
    })
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const cause = data && data.cause && data.cause[0] && data.cause[0].description;
    throw new Error(cause || (data && data.message) || 'Mercado Pago HTTP ' + res.status);
  }

  const transaction = (data.point_of_interaction && data.point_of_interaction.transaction_data) || {};
  if (!transaction.qr_code) throw new Error('Mercado Pago returned no Pix code');

  return {
    provider: 'mercadopago',
    paymentId: String(data.id),
    status: data.status || 'pending',
    qrCode: transaction.qr_code,
    qrCodeBase64: transaction.qr_code_base64 || '',
    ticketUrl: transaction.ticket_url || ''
  };
}

async function getPixPayment(env, paymentId) {
  if (pspMode(env) === 'mock') return { id: paymentId, status: 'pending' };

  const res = await fetch(MP_API + '/v1/payments/' + encodeURIComponent(paymentId), {
    headers: { authorization: 'Bearer ' + env.MP_ACCESS_TOKEN }
  });
  if (!res.ok) throw new Error('Mercado Pago HTTP ' + res.status);
  return res.json();
}

async function mercadopagoWebhook(request, env, url) {
  const mode = pspMode(env);
  if (!env.DB) return json({ error: 'not_configured' }, 503);

  const raw = await request.text();
  if (raw.length > 65536) return json({ error: 'payload_too_large' }, 413);

  let body = {};
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    body = {};
  }

  const type = body.type || body.topic || url.searchParams.get('type') || '';
  const dataId = url.searchParams.get('data.id') ||
    (body.data && body.data.id != null ? String(body.data.id) : '');

  if (env.MP_WEBHOOK_SECRET) {
    const valid = await verifyWebhookSignature(request, env.MP_WEBHOOK_SECRET, dataId);
    if (!valid) return json({ error: 'invalid_signature' }, 401);
  } else if (mode !== 'mock') {
    return json({ error: 'webhook_secret_missing' }, 503);
  }

  if (type && type !== 'payment') return json({ ok: true, ignored: type });
  if (!dataId) return json({ ok: true, ignored: 'no_payment_id' });

  await ensureSchema(env);

  if (mode === 'mock') {
    await markPaid(env, {
      providerPaymentId: dataId,
      providerStatus: body.status || 'approved',
      externalReference: body.external_reference
    });
    return json({ ok: true });
  }

  let payment;
  try {
    payment = await getPixPayment(env, dataId);
  } catch (err) {
    console.error('webhook lookup failed:', (err && err.message) || String(err));
    return json({ error: 'psp_lookup_failed' }, 502);
  }

  if (payment.status === 'approved') {
    await markPaid(env, {
      providerPaymentId: dataId,
      providerStatus: payment.status,
      externalReference: payment.external_reference
    });
  }

  return json({ ok: true });
}

// x-signature: ts=<epoch>,v1=<hex>; manifest: id:<data.id>;request-id:<x-request-id>;ts:<ts>;
async function verifyWebhookSignature(request, secret, dataId) {
  if (!dataId) return false;

  const signature = request.headers.get('x-signature') || '';
  const requestId = request.headers.get('x-request-id') || '';

  const parts = {};
  signature.split(',').forEach((piece) => {
    const index = piece.indexOf('=');
    if (index > 0) parts[piece.slice(0, index).trim()] = piece.slice(index + 1).trim();
  });
  if (!parts.ts || !parts.v1) return false;

  let manifest = 'id:' + String(dataId).toLowerCase() + ';';
  if (requestId) manifest += 'request-id:' + requestId + ';';
  manifest += 'ts:' + parts.ts + ';';

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(manifest));
  const expected = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');

  return constantTimeEqual(expected, parts.v1.toLowerCase());
}
