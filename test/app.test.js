import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { loadContent } from '../server/content.js';
import { openDb } from '../server/db.js';
import { convert } from '../scripts/import.js';

const root = join(import.meta.dirname, '..');
const content = loadContent(join(root, 'content'));
const KEY = 'sk_test_x';
const servers = [];
let paystackBase, paystackTx, paid, open, demo;

const listen = s => new Promise(r => { servers.push(s); s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)); });
const boot = config => listen(createApp({
  db: openDb(':memory:'), content, publicDir: join(root, 'public'),
  config: { appUrl: 'http://localhost', paywall: true, priceNaira: 1000, paystackBase, ...config },
}));

/** A tiny browser: remembers the session cookie. */
function client(base) {
  let cookie = '';
  return async (path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}
const person = (name, subjects = ['physics', 'chemistry', 'biology']) => ({ username: name, email: `${name}@example.com`, password: 'password1', subjects });

before(async () => {
  paystackBase = await listen(createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    if (req.url === '/transaction/initialize') {
      const b = JSON.parse(raw);
      paystackTx = { status: 'abandoned', reference: b.reference, amount: b.amount, currency: b.currency };
      res.end(JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.example/x' } }));
    } else res.end(JSON.stringify({ status: true, data: paystackTx }));
  }));
  paid = await boot({ paystackKey: KEY });
  open = await boot({ paywall: false });
  demo = await boot({ demoPayments: true });
});
after(() => servers.forEach(s => { s.closeAllConnections(); s.close(); }));

test('every bundled paper is valid and every subject has questions and notes', () => {
  const notes = JSON.parse(content.notes);
  for (const s of content.subjects) {
    assert.ok(s.sets.length, s.id);
    assert.ok(notes[s.id]?.length, s.id);
  }
});

test('paywall off opens everything; paywall on opens only free English', async () => {
  assert.equal((await client(open)('/api/questions/physics/practice-1')).status, 200);
  assert.equal((await client(paid)('/api/questions/english/practice-1')).status, 200);
  assert.equal((await client(paid)('/api/questions/physics/practice-1')).status, 401);
});

test('signup validates, adds English, and rejects duplicates and extra subjects', async () => {
  const c = client(paid);
  assert.equal((await c('/api/signup', person('x'))).status, 400);
  assert.equal((await c('/api/signup', person('many', ['physics', 'chemistry', 'biology', 'economics']))).status, 400);
  const r = await c('/api/signup', person('ada'));
  assert.deepEqual(r.data.user.subjects, ['english', 'physics', 'chemistry', 'biology']);
  assert.equal(r.data.user.password, undefined);
  assert.equal((await client(paid)('/api/signup', { ...person('ADA'), email: 'other@example.com' })).status, 409);
  assert.equal((await c('/api/me')).data.user.username, 'ada');
  await c('/api/logout', {});
  assert.equal((await c('/api/me')).data.user, null);
  assert.equal((await c('/api/login', { username: 'ada', password: 'wrong' })).status, 401);
  assert.equal((await c('/api/login', { username: 'ada', password: 'password1' })).status, 200);
  assert.equal((await client(paid)('/api/recover-username', { email: 'ada@example.com', password: 'password1' })).data.username, 'ada');
});

test('repeated wrong passwords are blocked', async () => {
  const c = client(paid);
  for (let i = 0; i < 10; i++) assert.equal((await c('/api/login', { username: 'ghost', password: 'no' })).status, 401);
  assert.equal((await c('/api/login', { username: 'ghost', password: 'no' })).status, 429);
});

test('payment unlocks only after Paystack confirms the right amount, for chosen subjects only', async () => {
  const c = client(paid);
  await c('/api/signup', person('bola'));
  assert.equal((await c('/api/questions/physics/practice-1')).status, 402);
  assert.equal((await c('/api/pay/init', {})).data.url, 'https://checkout.example/x');
  const { reference } = paystackTx;
  assert.equal((await c('/api/pay/verify', { reference })).status, 402);
  paystackTx = { ...paystackTx, status: 'success', amount: 100 };
  assert.equal((await c('/api/pay/verify', { reference })).status, 402);
  const thief = client(paid);
  await thief('/api/signup', person('thief'));
  assert.equal((await thief('/api/pay/verify', { reference })).status, 404);
  paystackTx.amount = 100_000;
  assert.equal((await c('/api/pay/verify', { reference })).data.user.paid, true);
  assert.equal((await c('/api/questions/physics/practice-1')).status, 200);
  assert.equal((await c('/api/questions/economics/practice-1')).status, 403);
  assert.equal((await c('/api/subjects', { subjects: ['economics'] })).status, 409);
});

test('webhook needs a valid signature', async () => {
  const c = client(paid);
  await c('/api/signup', person('chidi'));
  await c('/api/pay/init', {});
  const body = JSON.stringify({ event: 'charge.success', data: { ...paystackTx, status: 'success' } });
  const sign = k => ({ 'x-paystack-signature': createHmac('sha512', k).update(body).digest('hex') });
  assert.equal((await client(paid)('/api/pay/webhook', body, sign('wrong'))).status, 401);
  assert.equal((await c('/api/me')).data.user.paid, false);
  assert.equal((await client(paid)('/api/pay/webhook', body, sign(KEY))).status, 200);
  assert.equal((await c('/api/me')).data.user.paid, true);
});

test('demo payments work only when switched on', async () => {
  const c = client(demo);
  await c('/api/signup', person('dayo'));
  const url = new URL((await c('/api/pay/init', {})).data.url);
  assert.equal((await c('/api/pay/verify', { reference: url.searchParams.get('reference') })).data.user.paid, true);
  const o = client(open);
  await o('/api/signup', person('dayo'));
  assert.equal((await o('/api/pay/init', {})).status, 503);
});

test('files outside public are not served', async () => {
  assert.equal((await client(open)('/..%2fpackage.json')).status, 404);
});

test('CSV import handles quotes and reports mistakes', () => {
  const head = 'subject,year,number,question,a,b,c,d,answer,passage\n';
  const papers = convert(head + 'Literature in English,2020,2,"Who, exactly, said ""hi""?",W,X,Y,Z,c,\nliterature,2020,1,"Two\nlines",W,X,Y,Z,A,Some text\n');
  const [first, second] = papers.get('literature/2020');
  assert.equal(first.question, 'Two\nlines');
  assert.equal(second.question, 'Who, exactly, said "hi"?');
  assert.equal(second.answer, 'C');
  assert.throws(() => convert(head + 'physics,2020,1,Q,W,X,,Z,E,\nmagic,2020,1,Q,W,X,Y,Z,A,\n'), /unknown subject "magic"[\s\S]*none left blank[\s\S]*answer must be/);
});
