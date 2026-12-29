import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { extname, join, normalize, sep } from 'node:path';
import { SUBJECTS } from './content.js';
import { checkPassword, hashPassword } from './db.js';

const SESSION_DAYS = 90;
const MAX_SUBJECTS = 4;
const MAX_BODY = 100_000;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };
const sha256 = s => createHash('sha256').update(s).digest('hex');
const dummyHash = hashPassword('no such user');

export function createApp({ db, content, publicDir, config }) {
  const {
    appUrl, paywall, priceNaira, paystackKey, demoPayments, about = {},
    paystackBase = 'https://api.paystack.co',
  } = config;
  const demo = demoPayments && !paystackKey;
  const priceKobo = priceNaira * 100;
  const secure = appUrl.startsWith('https:') ? '; Secure' : '';

  // --- login throttling: 10 failures per account name and address in 15 minutes ---
  const failures = new Map();
  const WINDOW = 15 * 60_000;
  setInterval(() => {
    for (const [k, v] of failures) if (v.until < Date.now()) failures.delete(k);
  }, WINDOW).unref();

  function authenticate(req, column, value, password) {
    const key = `${req.socket.remoteAddress}|${String(value).toLowerCase().slice(0, 200)}`;
    const f = failures.get(key);
    if (f && f.until > Date.now() && f.count >= 10) fail(429, 'Too many attempts. Try again in 15 minutes.');
    const user = db.prepare(`SELECT * FROM users WHERE ${column} = ?`).get(String(value ?? '').trim());
    const ok = checkPassword(String(password ?? ''), user?.password ?? dummyHash);
    if (!user || !ok) {
      const live = f && f.until > Date.now();
      failures.set(key, { count: live ? f.count + 1 : 1, until: live ? f.until : Date.now() + WINDOW });
      fail(401, `Wrong ${column} or password.`);
    }
    failures.delete(key);
    return user;
  }

  // --- sessions ---
  const tokenOf = req => /(?:^|;\s*)session=([a-f0-9]{64})/.exec(req.headers.cookie ?? '')?.[1];
  function currentUser(req) {
    const token = tokenOf(req);
    return token && db.prepare(
      'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?',
    ).get(sha256(token), Date.now());
  }
  const requireUser = req => currentUser(req) ?? fail(401, 'Please sign in first.');
  function startSession(res, userId) {
    const token = randomBytes(32).toString('hex');
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sha256(token), userId, Date.now() + SESSION_DAYS * 864e5);
    res.setHeader('Set-Cookie', `session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`);
  }
  const publicUser = u => ({ username: u.username, email: u.email, subjects: JSON.parse(u.subjects), paid: !!u.paid_at });
  const userById = id => db.prepare('SELECT * FROM users WHERE id = ?').get(id);

  function cleanSubjects(list) {
    if (!Array.isArray(list)) fail(400, 'Choose your subjects.');
    const chosen = [...new Set(['english', ...list])];
    if (chosen.some(id => !SUBJECTS.some(s => s.id === id))) fail(400, 'Unknown subject.');
    if (chosen.length > MAX_SUBJECTS) fail(400, 'Choose at most three subjects besides English.');
    if (chosen.length < 2) fail(400, 'Choose at least one subject besides English.');
    return chosen;
  }

  // --- payments ---
  async function paystack(path, options = {}) {
    let res, data;
    try {
      res = await fetch(paystackBase + path, {
        ...options,
        headers: { Authorization: `Bearer ${paystackKey}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(20_000),
      });
      data = await res.json();
    } catch {
      fail(502, 'Could not reach Paystack. Please try again.');
    }
    if (!res.ok || !data.status) {
      console.error('Paystack error', res.status, data.message);
      fail(502, 'Paystack could not process the request. Please try again.');
    }
    return data.data;
  }

  /** Unlocks the account only if the transaction matches what we asked Paystack to charge. */
  function settle(payment, tx) {
    if (tx.status !== 'success') return false;
    if (tx.reference !== payment.reference || tx.amount !== payment.amount_kobo || tx.currency !== 'NGN') {
      console.error('Payment mismatch for', payment.reference);
      return false;
    }
    db.prepare("UPDATE payments SET status = 'success' WHERE reference = ?").run(payment.reference);
    db.prepare('UPDATE users SET paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP) WHERE id = ?').run(payment.user_id);
    return true;
  }
  const findPayment = ref => db.prepare('SELECT * FROM payments WHERE reference = ?').get(String(ref ?? ''));

  const routes = {
    'GET /api/config': () => ({ paywall, priceNaira, payments: paystackKey ? 'paystack' : demo ? 'demo' : 'off', about }),
    'GET /api/catalog': () => content.subjects,
    'GET /api/notes': () => content.notes,
    'GET /api/me': ({ req }) => { const u = currentUser(req); return { user: u ? publicUser(u) : null }; },

    'POST /api/signup': ({ res, body }) => {
      const username = String(body.username ?? '').trim();
      const email = String(body.email ?? '').trim().toLowerCase();
      const password = String(body.password ?? '');
      if (!/^[A-Za-z0-9_.-]{3,30}$/.test(username)) fail(400, 'Username must be 3 to 30 letters, numbers, dots, dashes or underscores.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) fail(400, 'Enter a valid email address.');
      if (password.length < 8 || password.length > 200) fail(400, 'Password must be at least 8 characters.');
      const subjects = cleanSubjects(body.subjects);
      if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) fail(409, 'That username is taken.');
      if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) fail(409, 'That email already has an account. Sign in instead.');
      const { lastInsertRowid } = db.prepare('INSERT INTO users (username, email, password, subjects) VALUES (?, ?, ?, ?)')
        .run(username, email, hashPassword(password), JSON.stringify(subjects));
      startSession(res, lastInsertRowid);
      return { user: publicUser(userById(lastInsertRowid)) };
    },
    'POST /api/login': ({ req, res, body }) => {
      const user = authenticate(req, 'username', body.username, body.password);
      startSession(res, user.id);
      return { user: publicUser(user) };
    },
    // The password is required so that strangers cannot look up who owns an email address.
    'POST /api/recover-username': ({ req, body }) => ({ username: authenticate(req, 'email', body.email, body.password).username }),
    'POST /api/logout': ({ req, res }) => {
      const token = tokenOf(req);
      if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
      res.setHeader('Set-Cookie', `session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
      return { user: null };
    },
    'POST /api/subjects': ({ req, body }) => {
      const user = requireUser(req);
      if (user.paid_at) fail(409, 'Subjects cannot be changed after payment.');
      db.prepare('UPDATE users SET subjects = ? WHERE id = ?').run(JSON.stringify(cleanSubjects(body.subjects)), user.id);
      return { user: publicUser(userById(user.id)) };
    },

    'POST /api/pay/init': async ({ req }) => {
      const user = requireUser(req);
      if (user.paid_at) fail(409, 'You have already paid.');
      if (!paystackKey && !demo) fail(503, 'Payments are not set up yet.');
      const reference = `utme-${randomBytes(12).toString('hex')}`;
      const callback = `${appUrl}/?paid=1`;
      db.prepare('INSERT INTO payments (reference, user_id, amount_kobo) VALUES (?, ?, ?)').run(reference, user.id, priceKobo);
      if (demo) return { url: `${callback}&reference=${reference}` };
      const tx = await paystack('/transaction/initialize', {
        method: 'POST',
        body: JSON.stringify({ email: user.email, amount: priceKobo, currency: 'NGN', reference, callback_url: callback }),
      });
      return { url: tx.authorization_url };
    },
    'POST /api/pay/verify': async ({ req, body }) => {
      const user = requireUser(req);
      const payment = findPayment(body.reference);
      if (!payment || payment.user_id !== user.id) fail(404, 'Payment not found.');
      if (payment.status !== 'success') {
        const tx = demo
          ? { status: 'success', reference: payment.reference, amount: payment.amount_kobo, currency: 'NGN' }
          : paystackKey ? await paystack(`/transaction/verify/${encodeURIComponent(payment.reference)}`)
            : fail(503, 'Payments are not set up yet.');
        if (!settle(payment, tx)) fail(402, 'Payment has not been completed yet. If you were charged, check again in a minute.');
      }
      return { user: publicUser(userById(user.id)) };
    },
    'POST /api/pay/webhook': ({ req, raw, body }) => {
      if (!paystackKey) fail(404, 'Not found');
      const expected = createHmac('sha512', paystackKey).update(raw).digest();
      const given = Buffer.from(String(req.headers['x-paystack-signature'] ?? ''), 'hex');
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) fail(401, 'Bad signature');
      if (body.event === 'charge.success') {
        const payment = findPayment(body.data?.reference);
        if (payment) settle(payment, body.data);
      }
      return { ok: true };
    },
  };

  function questions(req, key) {
    const item = content.bodies.get(key) ?? fail(404, 'No such question set.');
    if (paywall && !item.free) {
      const user = requireUser(req);
      if (!user.paid_at) fail(402, 'Complete payment to open this subject.');
      if (!JSON.parse(user.subjects).includes(item.subject)) fail(403, 'This subject is not in your plan.');
    }
    return item.body;
  }

  async function readBody(req) {
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) fail(415, 'Expected JSON.');
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) fail(413, 'Request too large.');
      chunks.push(c);
    }
    const raw = Buffer.concat(chunks);
    try {
      const body = JSON.parse(raw.toString() || '{}');
      if (body && typeof body === 'object') return { raw, body };
    } catch { /* reported below */ }
    fail(400, 'Invalid JSON.');
  }

  async function serveFile(res, path) {
    const file = normalize(join(publicDir, path === '/' ? 'index.html' : path));
    if (!file.startsWith(publicDir + sep)) fail(404, 'Not found');
    let data;
    try { data = await readFile(file); } catch { fail(404, 'Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  }

  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'");
    try {
      let path;
      try { path = decodeURIComponent(req.url.split('?')[0]); } catch { fail(400, 'Bad address'); }
      if (!path.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') fail(405, 'Method not allowed');
        return await serveFile(res, path);
      }
      let result;
      const set = req.method === 'GET' && /^\/api\/questions\/([a-z]+\/[a-z0-9-]+)$/.exec(path);
      if (set) result = questions(req, set[1]);
      else {
        const key = `${req.method} ${path}`;
        const route = Object.hasOwn(routes, key) ? routes[key] : fail(404, 'Not found');
        result = await route({ req, res, ...(req.method === 'POST' ? await readBody(req) : {}) });
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(Buffer.isBuffer(result) ? result : JSON.stringify(result));
    } catch (err) {
      if (!(err instanceof HttpError)) console.error(err);
      if (res.headersSent) return res.destroy();
      res.writeHead(err.status ?? 500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: err instanceof HttpError ? err.message : 'Something went wrong. Please try again.' }));
    }
  });
}
