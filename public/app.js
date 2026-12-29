import { api, cached, freeSpace, kv, papers } from './store.js';

const PAGE = 15;
const LETTERS = 'ABCDE';
const $ = s => document.querySelector(s);
const bar = $('#bar'), view = $('#view');

let config, catalog, user;

// ---------- small helpers ----------
/** h('button.primary', { onclick }, 'Go'). Text is always inserted as text, never as HTML. */
function h(spec, props, ...children) {
  if (props === null || typeof props !== 'object' || props instanceof Node || Array.isArray(props)) { children.unshift(props); props = {}; }
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k.includes('-') || k === 'for' || k === 'role') el.setAttribute(k, v);
    else el[k] = v;
  }
  el.append(...children.flat().filter(c => c != null && c !== false));
  return el;
}
const go = hash => { location.hash = hash; };
const kb = bytes => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const clock = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

let toastTimer;
function toast(text) {
  $('#toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').textContent = ''; }, 5000);
}

/** Opens a dialog and resolves with the value of the button pressed (null if dismissed). */
function dialog(title, content, buttons) {
  return new Promise(resolve => {
    let result = null;
    const box = h('dialog', { 'aria-label': title, onclose: () => { box.remove(); resolve(result); } },
      h('h2', title), content,
      h('div.actions', buttons.map(([label, value, cls]) => h(`button${cls ? `.${cls}` : ''}`, {
        type: 'button', onclick: () => { result = typeof value === 'function' ? value() : value; box.close(); },
      }, label))));
    document.body.append(box);
    box.showModal();
  });
}

// ---------- data ----------
const subjectOf = id => catalog.find(s => s.id === id);
const setOf = (sid, id) => subjectOf(sid)?.sets.find(s => s.id === id);
const titleOf = (sid, set) => `${subjectOf(sid)?.name ?? sid}, ${setOf(sid, set)?.label ?? set}`;
const canOpen = (sid, set) => !config.paywall || set.free || !!(user?.paid && user.subjects.includes(sid));

function setUser(u) { user = u; kv.set('api:me', { user: u }); }

async function loadPaper(sid, setId) {
  const set = setOf(sid, setId);
  if (!set) throw new Error('That question set does not exist.');
  if (!canOpen(sid, set)) throw new Error('This subject is locked.');
  const key = `${sid}/${setId}`;
  const saved = await papers.get(key);
  if (saved?.version === set.version) return saved.questions;
  try {
    const questions = await api(`questions/${key}`);
    await papers.put(key, { version: set.version, questions }).catch(() => {});
    return questions;
  } catch (e) {
    if (saved && e.offline) return saved.questions;
    throw e;
  }
}

/** Downloads everything the user may open. Checks the space on the phone first. */
async function downloadModules(subjectIds) {
  const wanted = [];
  for (const id of subjectIds) for (const set of subjectOf(id).sets) {
    if (canOpen(id, set) && (await papers.get(`${id}/${set.id}`))?.version !== set.version) wanted.push([id, set]);
  }
  if (!wanted.length) return toast('Everything is already on this phone.');
  const size = wanted.reduce((n, [, s]) => n + s.bytes, 0);
  const free = await freeSpace();
  if (free !== null && free < size) {
    await dialog('Not enough space', h('p', `This download needs ${kb(size)}, but only ${kb(Math.max(0, free))} is free on this phone. Delete some files and try again.`), [['OK', null, 'primary']]);
    return;
  }
  const ok = await dialog('Download questions', h('p', `${plural(wanted.length, 'question set')} will use ${kb(size)} on this phone.${free === null ? '' : ` ${kb(free)} is available.`}`),
    [['Not now', false], ['Download', true, 'primary']]);
  if (!ok) return;
  let done = 0;
  const failed = [];
  for (const [id, set] of wanted) {
    toast(`Downloading ${++done} of ${wanted.length}…`);
    try {
      const questions = await api(`questions/${id}/${set.id}`);
      await papers.put(`${id}/${set.id}`, { version: set.version, questions });
    } catch (e) {
      failed.push(e.name === 'QuotaExceededError' ? 'There is not enough space on this phone.' : e.message);
      break;
    }
  }
  if (location.hash === '#/downloads') await render();
  toast(failed.length ? `Download stopped. ${failed[0]}` : 'Download complete. You can now study offline.');
}

async function removeLockedPapers() {
  for (const key of await papers.keys()) {
    const [sid, id] = key.split('/');
    const set = setOf(sid, id);
    if (!set || !canOpen(sid, set)) await papers.remove(key);
  }
}

// ---------- app bar ----------
function applyTheme() {
  const dark = kv.get('dark', matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  return dark;
}

function setBar(title, { back, tools = [] } = {}) {
  document.title = title === 'UTME Test Prep' ? title : `${title} | UTME Test Prep`;
  const dark = applyTheme();
  bar.replaceChildren(
    back === undefined ? '' : h('button.icon', { 'aria-label': 'Back', onclick: () => go(back) }, '←'),
    h('h1', title), ...tools,
    h('button.icon', {
      'aria-label': 'Dark mode', 'aria-pressed': String(dark),
      onclick: e => { kv.set('dark', !applyTheme()); e.currentTarget.setAttribute('aria-pressed', String(applyTheme())); },
    }, h('span.moon')),
    menuButton());
}

function menuButton() {
  const item = (label, action) => h('button', { type: 'button', role: 'menuitem', onclick: () => { menu.hidden = true; action(); } }, label);
  const menu = h('div.menu', { hidden: true, role: 'menu' },
    user && h('div.who', user.username),
    item('Home', () => go('/')),
    item('Downloads', () => go('/downloads')),
    item('My results', () => go('/results')),
    user ? !user.paid && config.payments !== 'off' && item('Upgrade', () => go('/checkout')) : item('Sign up', () => go('/signup')),
    !user && item('Sign in', () => go('/login')),
    item('About', about),
    user && item('Sign out', signOut));
  const button = h('button.icon', {
    'aria-label': 'Menu', 'aria-haspopup': 'menu',
    onclick: () => { menu.hidden = !menu.hidden; if (!menu.hidden) menu.querySelector('button').focus(); },
  }, user ? h('span.avatar', user.username[0].toUpperCase()) : '⋮');
  return h('div.menuwrap', {
    onkeydown: e => { if (e.key === 'Escape') { menu.hidden = true; button.focus(); } },
    onfocusout: e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) menu.hidden = true; },
  }, button, menu);
}
document.addEventListener('click', e => {
  const menu = $('.menu');
  if (menu && !e.target.closest('.menuwrap')) menu.hidden = true;
});

function about() {
  const a = config.about;
  dialog('About', h('div',
    h('p', a.maker ? `This app was made by ${a.maker}.` : 'UTME Test Prep: past questions, timed mock tests and notes.'),
    a.email && h('p', `Email: ${a.email}`), a.twitter && h('p', `Twitter: ${a.twitter}`), a.whatsapp && h('p', `WhatsApp: ${a.whatsapp}`),
  ), [['Close', null, 'primary']]);
}

async function signOut() {
  try { await api('logout', {}); } catch (e) { return toast(e.message); }
  setUser(null);
  await removeLockedPapers();
  toast('Signed out.');
  if (location.hash === '#/' || !location.hash) render(); else go('/');
}

// ---------- screens ----------
function home() {
  setBar('UTME Test Prep');
  const tile = (label, icon, hash) => h('a.tile', { href: `#${hash}` }, h('span.glyph', { 'aria-hidden': 'true' }, icon), h('span', label));
  const test = kv.get('test');
  view.replaceChildren(
    test ? h('a.banner', { href: '#/test' }, `Your ${titleOf(test.sid, test.set)} test is still running. Return to test`) : '',
    h('nav.tiles',
      tile('Past Questions', '?', '/subjects/practice'),
      tile('Mock Test', '◷', '/subjects/mock'),
      tile('My Results', '✓', '/results'),
      tile('Notes', '≡', '/notes')));
}

function subjects(mode) {
  setBar(mode === 'mock' ? 'Mock Test' : 'Past Questions', { back: '/' });
  view.replaceChildren(h('div.list', catalog.map(s => {
    const locked = s.sets.length > 0 && !s.sets.some(x => canOpen(s.id, x));
    return h('button.row', { type: 'button', onclick: () => pickYear(s, mode) },
      h('span', s.name), locked ? h('span.tag', 'Locked') : !s.sets.length && h('span.tag', 'Coming soon'));
  })));
}

const testMinutes = count => Math.min(45, Math.max(5, count));

async function pickYear(subject, mode) {
  if (!subject.sets.length) return toast(`${subject.name} questions have not been added yet.`);
  const select = h('select', { id: 'year' }, subject.sets.map(s =>
    h('option', { value: s.id }, `${s.label}${canOpen(subject.id, s) ? '' : ' (locked)'}`)));
  const info = h('p.muted');
  const describe = () => {
    const s = setOf(subject.id, select.value);
    info.textContent = plural(s.count, 'question') + (mode === 'mock' ? `, ${testMinutes(s.count)} minutes` : '');
  };
  select.addEventListener('change', describe);
  describe();
  const id = await dialog(subject.name, h('div', h('label', { for: 'year' }, 'Choose a year'), select, info),
    [['Cancel', null], [mode === 'mock' ? 'Start test' : 'View questions', () => select.value, 'primary']]);
  if (!id) return;
  if (!canOpen(subject.id, setOf(subject.id, id))) return offerUpgrade(subject);
  if (mode === 'mock' && kv.get('test')) {
    const replace = await dialog('Test in progress', h('p', 'You already have a test running. Starting a new one discards it.'),
      [['Keep current test', false], ['Start new test', true, 'primary']]);
    if (!replace) return go('/test');
    kv.remove('test');
  }
  go(mode === 'mock' ? `/start/${subject.id}/${id}` : `/practice/${subject.id}/${id}`);
}

async function offerUpgrade(subject) {
  if (user?.paid) {
    return dialog('Not in your plan', h('p', `${subject.name} is not one of the subjects you paid for.`), [['OK', null, 'primary']]);
  }
  const ok = await dialog(`${subject.name} is locked`,
    h('p', user ? 'Complete payment to open your four subjects.' : 'Create an account to choose English and three other subjects.'),
    [['Not now', false], [user ? 'Go to checkout' : 'Sign up', true, 'primary']]);
  if (ok) go(user ? '/checkout' : `/signup/${subject.id}`);
}

/** The one question screen, used for study, tests and reviewing a finished test. */
function questionScreen({ questions, answers, onAnswer, readOnly, footer, startPage = 0, onPage }) {
  const pages = Math.ceil(questions.length / PAGE);
  let page = Math.min(startPage, pages - 1);
  const holder = h('div.questions');
  function draw(scroll) {
    const slice = questions.slice(page * PAGE, (page + 1) * PAGE);
    let passage = null;
    holder.replaceChildren(
      ...slice.flatMap(q => {
        const showPassage = q.passage && q.passage !== passage;
        passage = q.passage;
        const chosen = answers[q.number];
        const card = h(`fieldset.card${readOnly ? chosen === q.answer ? '.right' : '.wrong' : ''}`,
          h('legend', h('span.num', `${q.number}.`), ' ', h('span', q.question)),
          q.image && h('img', { src: q.image, alt: `Diagram for question ${q.number}` }),
          q.options.map((text, i) => {
            const letter = LETTERS[i];
            return h(`label.option${letter === q.answer ? '.correct' : ''}`,
              h('span.mark', { 'aria-label': letter === q.answer ? 'Correct answer' : '' }, letter === q.answer ? '✓' : ''),
              h('input', { type: 'radio', name: `q${q.number}`, value: letter, checked: chosen === letter, disabled: !!readOnly, onchange: () => onAnswer(q.number, letter) }),
              h('span', `${letter}. ${text}`));
          }),
          readOnly && !chosen && h('p.muted', 'Not answered'),
          q.explanation && h('p.explain', q.explanation));
        return showPassage ? [h('div.passage', q.passage), card] : [card];
      }),
      pages > 1 && h('nav.pager', { 'aria-label': 'Pages' },
        h('button', { type: 'button', disabled: page === 0, onclick: () => turn(-1) }, 'Previous'),
        h('span', `Page ${page + 1} of ${pages}`),
        h('button', { type: 'button', disabled: page === pages - 1, onclick: () => turn(1) }, 'Next')) || '',
      footer ?? '');
    if (scroll) { scrollTo(0, 0); view.focus({ preventScroll: true }); }
  }
  function turn(by) { page += by; onPage?.(page); draw(true); }
  draw(false);
  return { element: holder, redraw: () => draw(false) };
}

async function practice(sid, set) {
  const questions = await loadPaper(sid, set);
  return () => {
    const key = `answers:${sid}/${set}`;
    let answers = kv.get(key, {});
    const toggle = h('button.answers', {
      type: 'button', 'aria-pressed': 'false', 'aria-label': 'Show answers', title: 'Show or hide answers',
      onclick: () => toggle.setAttribute('aria-pressed', String(view.classList.toggle('show'))),
    });
    setBar(titleOf(sid, set), { back: '/subjects/practice', tools: [toggle] });
    const draw = () => {
      view.replaceChildren(questionScreen({
        questions, answers,
        onAnswer: (n, letter) => { answers[n] = letter; kv.set(key, answers); },
        footer: h('button.wide', { type: 'button', onclick: () => { answers = {}; kv.remove(key); draw(); toast('Your answers were cleared.'); } }, 'Clear my answers'),
      }).element);
    };
    draw();
  };
}

async function startTest(sid, set) {
  if (kv.get('test')) return () => location.replace('#/test');
  const questions = await loadPaper(sid, set);
  return () => {
    setBar(titleOf(sid, set), { back: '/subjects/mock' });
    const number = h('div.count', '3');
    view.replaceChildren(h('div.countdown', { role: 'timer', 'aria-live': 'assertive' }, h('p', 'Your time starts in'), number));
    const steps = ['2', '1', 'Now!'];
    const tick = setInterval(() => {
      if (steps.length) { number.textContent = steps.shift(); return; }
      clearInterval(tick);
      const now = Date.now();
      kv.set('test', { sid, set, answers: {}, page: 0, startedAt: now, deadline: now + testMinutes(questions.length) * 60_000 });
      location.replace('#/test');
    }, 1000);
    cleanup = () => clearInterval(tick);
  };
}

async function test() {
  const t = kv.get('test');
  if (!t) return () => location.replace('#/');
  const questions = await loadPaper(t.sid, t.set);
  return () => {
    const timer = h('span.timer', { role: 'timer' });
    setBar(titleOf(t.sid, t.set), { back: '/', tools: [timer] });
    const update = () => {
      const left = t.deadline - Date.now();
      timer.textContent = `Time left ${clock(left)}`;
      timer.classList.toggle('low', left <= 5 * 60_000);
      timer.classList.toggle('blink', left <= 60_000);
    };
    update();
    const tick = setInterval(update, 250);
    cleanup = () => clearInterval(tick);
    const submit = async () => {
      const missing = questions.filter(q => !t.answers[q.number]).length;
      const ok = await dialog('Submit test?', h('p', missing ? `You have not answered ${plural(missing, 'question')}.` : 'You have answered every question.'),
        [['Keep working', false], ['Submit', true, 'primary']]);
      if (ok && kv.get('test')) finishTest();
    };
    view.replaceChildren(questionScreen({
      questions, answers: t.answers, startPage: t.page,
      onAnswer: (n, letter) => { t.answers[n] = letter; kv.set('test', t); },
      onPage: p => { t.page = p; kv.set('test', t); },
      footer: h('button.primary.wide', { type: 'button', onclick: submit }, 'Submit test'),
    }).element);
  };
}

let finishing = false;
async function finishTest(timeUp) {
  const t = kv.get('test');
  if (!t || finishing) return;
  finishing = true;
  try {
    const questions = await loadPaper(t.sid, t.set);
    const score = questions.filter(q => t.answers[q.number] === q.answer).length;
    const results = kv.get('results', []);
    results.unshift({
      id: t.startedAt, sid: t.sid, set: t.set, answers: t.answers, score, total: questions.length,
      seconds: Math.round((Math.min(Date.now(), t.deadline) - t.startedAt) / 1000),
    });
    kv.set('results', results.slice(0, 100));
    kv.remove('test');
    document.querySelectorAll('dialog').forEach(d => d.close());
    if (timeUp) toast('Time is up. Your test was submitted.');
    location.replace(`#/result/${t.startedAt}`);
  } catch (e) {
    if (timeUp) { kv.remove('test'); location.replace('#/'); }
    toast(`Your test could not be marked. ${e.message}`);
  } finally { finishing = false; }
}
// Runs on every screen, so a test still ends on time if the user has wandered off.
setInterval(() => { const t = catalog && kv.get('test'); if (t && Date.now() >= t.deadline) finishTest(true); }, 500);

const percent = r => Math.round(r.score / r.total * 100);

function results() {
  setBar('My Results', { back: '/' });
  const list = kv.get('results', []);
  view.replaceChildren(list.length
    ? h('div.list', list.map(r => h('a.row', { href: `#/result/${r.id}` },
      h('span', titleOf(r.sid, r.set), h('small', new Date(r.id).toLocaleDateString(undefined, { dateStyle: 'medium' }))),
      h('strong', `${percent(r)}%`))))
    : h('div.panel', h('p', 'You have not taken a mock test yet.'), h('a.button.primary', { href: '#/subjects/mock' }, 'Take a mock test')));
}

async function result(id) {
  const r = kv.get('results', []).find(x => String(x.id) === id);
  if (!r) return () => location.replace('#/results');
  const questions = await loadPaper(r.sid, r.set).catch(() => null);
  return () => {
    setBar(titleOf(r.sid, r.set), { back: '/results' });
    view.classList.add('show');
    view.replaceChildren(
      h('div.score', h('strong', `${percent(r)}%`), h('p', `${r.score} of ${r.total} correct in ${clock(r.seconds * 1000)}`),
        h('a.button', { href: `#/start/${r.sid}/${r.set}` }, 'Take it again')),
      questions ? questionScreen({ questions, answers: r.answers, readOnly: true }).element : h('div.panel', h('p', 'The questions for this test are not available now.')));
  };
}

function notes() {
  setBar('Notes', { back: '/' });
  view.replaceChildren(h('div.list', catalog.map(s => h('a.row', { href: `#/notes/${s.id}` }, s.name))));
}
async function note(sid) {
  const topics = (await cached('notes'))[sid] ?? [];
  return () => {
    setBar(`${subjectOf(sid)?.name ?? ''} Notes`, { back: '/notes' });
    view.replaceChildren(...(topics.length
      ? topics.map(t => h('section.card', h('h2', t.title), h('ul', t.points.map(p => h('li', p)))))
      : [h('div.panel', h('p', 'No notes for this subject yet.'))]));
  };
}

// ---------- accounts ----------
function form(fields, submitLabel, onSubmit, ...after) {
  const error = h('p.error', { role: 'alert' });
  const button = h('button.primary.wide', { type: 'submit' }, submitLabel);
  return h('form.panel', {
    onsubmit: async e => {
      e.preventDefault();
      error.textContent = '';
      button.disabled = true;
      try { await onSubmit(new FormData(e.currentTarget)); } catch (err) { error.textContent = err.message; }
      button.disabled = false;
    },
  }, ...fields, error, button, ...after);
}
const field = (label, name, props) => h('label.field', label, h('input', { name, required: true, ...props }));

function subjectBoxes(selected) {
  const boxes = catalog.map(s => h('label.check',
    h('input', { type: 'checkbox', name: 'subjects', value: s.id, checked: s.id === 'english' || selected.includes(s.id), disabled: s.id === 'english' }), s.name));
  const count = h('p.muted');
  const group = h('fieldset.subjects', { onchange: () => limit() }, h('legend', 'Choose three subjects to go with English'), boxes, count);
  function limit() {
    const inputs = boxes.map(b => b.querySelector('input')).filter(i => i.value !== 'english');
    const n = inputs.filter(i => i.checked).length;
    for (const i of inputs) i.disabled = !i.checked && n >= 3;
    count.textContent = `${n} of 3 chosen`;
  }
  limit();
  return group;
}

async function afterAccount() {
  if (config.paywall && !user.paid) return go('/checkout');
  // pushState fires no hashchange, so the redraw cannot close the download prompt.
  history.pushState(null, '', '#/downloads');
  await render();
  downloadModules(user.subjects);
}

function signup(sid) {
  if (user) return location.replace('#/');
  setBar('Sign up', { back: '/' });
  view.replaceChildren(form([
    field('Username', 'username', { autocomplete: 'username', minLength: 3, maxLength: 30, autocapitalize: 'none' }),
    field('Email', 'email', { type: 'email', autocomplete: 'email' }),
    field('Password (at least 8 characters)', 'password', { type: 'password', autocomplete: 'new-password', minLength: 8 }),
    subjectBoxes(sid && subjectOf(sid) ? [sid] : []),
  ], 'Sign up', async d => {
    const chosen = d.getAll('subjects');
    if (chosen.length !== 3) throw new Error('Choose three subjects to go with English.');
    setUser((await api('signup', { username: d.get('username'), email: d.get('email'), password: d.get('password'), subjects: chosen })).user);
    await afterAccount();
  }, h('p', 'Already have an account? ', h('a', { href: '#/login' }, 'Sign in'))));
}

function login() {
  if (user) return location.replace('#/');
  setBar('Sign in', { back: '/' });
  view.replaceChildren(form([
    field('Username', 'username', { autocomplete: 'username', autocapitalize: 'none' }),
    field('Password', 'password', { type: 'password', autocomplete: 'current-password' }),
  ], 'Sign in', async d => {
    setUser((await api('login', { username: d.get('username'), password: d.get('password') })).user);
    await afterAccount();
  }, h('p', h('a', { href: '#/recover' }, 'Forgot your username?')), h('p', 'New here? ', h('a', { href: '#/signup' }, 'Sign up'))));
}

function recover() {
  setBar('Find username', { back: '/login' });
  const found = h('p', { role: 'status' });
  view.replaceChildren(form([
    field('Email', 'email', { type: 'email', autocomplete: 'email' }),
    field('Password', 'password', { type: 'password', autocomplete: 'current-password' }),
  ], 'Show my username', async d => {
    found.textContent = '';
    const { username } = await api('recover-username', { email: d.get('email'), password: d.get('password') });
    found.replaceChildren('Your username is ', h('strong', username), '. ', h('a', { href: '#/login' }, 'Sign in'));
  }, found));
}

function checkout() {
  if (!user) return location.replace('#/login');
  setBar('Checkout', { back: '/' });
  if (user.paid) {
    return view.replaceChildren(h('div.panel', h('p', 'Your account is fully paid.'), h('a.button.primary', { href: '#/downloads' }, 'Go to downloads')));
  }
  const available = config.payments !== 'off';
  view.replaceChildren(form([
    h('p.price', `₦${config.priceNaira.toLocaleString('en-NG')}`),
    h('p', 'One payment opens every year for your four subjects.'),
    h('p.muted', `Receipt goes to ${user.email}`),
    subjectBoxes(user.subjects),
    config.payments === 'demo' && h('p.notice', 'Demo mode: no money will be taken.'),
    config.payments === 'paystack' && h('p.muted', 'You will pay on Paystack by card, bank transfer or USSD, whichever it offers you.'),
    !available && h('p.notice', 'Payments are not available yet. You can continue with the free questions.'),
  ].filter(Boolean), 'Pay now', async d => {
    if (!available) throw new Error('Payments are not available yet.');
    const chosen = d.getAll('subjects');
    if (chosen.length !== 3) throw new Error('Choose three subjects to go with English.');
    setUser((await api('subjects', { subjects: chosen })).user);
    location.href = (await api('pay/init', {})).url;
  }, h('a.button.wide', { href: '#/' }, 'Continue free')));
}

/** Runs when Paystack sends the user back to /?paid=1&reference=... */
async function confirmPayment(reference) {
  setBar('Checkout', { back: '/' });
  view.replaceChildren(h('div.panel', h('p', 'Confirming your payment…')));
  try {
    setUser((await api('pay/verify', { reference })).user);
    history.replaceState(null, '', '/#/downloads');
    await render();
    toast('Payment received. Thank you!');
    downloadModules(user.subjects);
  } catch (e) {
    view.replaceChildren(h('div.panel', h('p.error', { role: 'alert' }, e.message),
      h('button.primary.wide', { type: 'button', onclick: () => confirmPayment(reference) }, 'Check again'),
      h('button.wide', { type: 'button', onclick: () => { history.replaceState(null, '', '/#/checkout'); render(); } }, 'Back to checkout')));
  }
}

async function downloads() {
  const saved = new Set(await papers.keys());
  const free = await freeSpace();
  return () => {
    setBar('Downloads', { back: '/' });
    const open = catalog.filter(s => s.sets.some(x => canOpen(s.id, x)));
    view.replaceChildren(
      h('div.list', open.map(s => {
        const sets = s.sets.filter(x => canOpen(s.id, x));
        const done = sets.filter(x => saved.has(`${s.id}/${x.id}`)).length;
        return h('button.row', { type: 'button', onclick: () => downloadModules([s.id]) },
          h('span', s.name, h('small', `${plural(sets.length, 'set')}, ${kb(sets.reduce((n, x) => n + x.bytes, 0))}`)),
          h('span.tag', done === sets.length ? 'On this phone' : done ? `${done} of ${sets.length} saved` : 'Download'));
      })),
      h('div.panel', free !== null && h('p.muted', `${kb(free)} available on this phone`),
        h('button.primary.wide', { type: 'button', onclick: () => downloadModules(open.map(s => s.id)) }, 'Download all')));
  };
}

// ---------- routing ----------
const routes = [
  [/^\/$/, home],
  [/^\/subjects\/(practice|mock)$/, subjects],
  [/^\/practice\/([a-z]+)\/([a-z0-9-]+)$/, practice],
  [/^\/start\/([a-z]+)\/([a-z0-9-]+)$/, startTest],
  [/^\/test$/, test],
  [/^\/results$/, results],
  [/^\/result\/(\d+)$/, result],
  [/^\/notes$/, notes],
  [/^\/notes\/([a-z]+)$/, note],
  [/^\/signup(?:\/([a-z]+))?$/, signup],
  [/^\/login$/, login],
  [/^\/recover$/, recover],
  [/^\/checkout$/, checkout],
  [/^\/downloads$/, downloads],
];
let cleanup = null, visit = 0;

/** Screens that load data return a draw function, which is skipped if the user has moved on meanwhile. */
async function render() {
  const mine = ++visit;
  cleanup?.();
  cleanup = null;
  document.querySelectorAll('dialog').forEach(d => d.close());
  const path = location.hash.slice(1) || '/';
  for (const [pattern, screen] of routes) {
    const m = pattern.exec(path);
    if (!m) continue;
    try {
      const pending = screen(...m.slice(1));
      const draw = pending instanceof Promise ? await pending : null;
      if (mine !== visit) return;
      view.classList.remove('show');
      draw?.();
    } catch (e) {
      if (mine !== visit) return;
      setBar('UTME Test Prep', { back: '/' });
      view.replaceChildren(h('div.panel', h('p.error', { role: 'alert' }, e.message), h('button.primary', { type: 'button', onclick: render }, 'Try again')));
    }
    scrollTo(0, 0);
    view.focus({ preventScroll: true });
    return;
  }
  location.replace('#/');
}

async function start() {
  applyTheme();
  try {
    let me;
    [config, catalog, me] = await Promise.all([cached('config'), cached('catalog'), cached('me')]);
    user = me.user;
  } catch (e) {
    view.replaceChildren(h('div.panel', h('p.error', { role: 'alert' }, e.message), h('button.primary', { type: 'button', onclick: start }, 'Try again')));
    return;
  }
  addEventListener('hashchange', render);
  const query = new URLSearchParams(location.search);
  if (query.get('paid') && query.get('reference')) await confirmPayment(query.get('reference'));
  else await render();
  // Free English and the notes live on the phone from the first visit.
  cached('notes').catch(() => {});
  for (const set of subjectOf('english').sets.filter(s => s.free)) loadPaper('english', set.id).catch(() => {});
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
start();
