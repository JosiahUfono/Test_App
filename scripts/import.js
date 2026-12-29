// Imports past questions from CSV. Usage: npm run import -- file.csv [more.csv]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SUBJECTS, validateQuestions } from '../server/content.js';

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (quoted) throw new Error('a quoted cell is never closed');
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}

const REQUIRED = ['subject', 'year', 'number', 'question', 'a', 'b', 'c', 'd', 'answer'];

/** Returns a map of "subject/year" to its questions, or throws listing every problem. */
export function convert(text) {
  const [head, ...rows] = parseCsv(text);
  const columns = (head ?? []).map(h => h.trim().toLowerCase());
  const missing = REQUIRED.filter(c => !columns.includes(c));
  if (missing.length) throw new Error(`missing columns: ${missing.join(', ')}`);
  const papers = new Map();
  const problems = [];
  rows.forEach((cells, i) => {
    const r = Object.fromEntries(columns.map((c, j) => [c, (cells[j] ?? '').trim()]));
    const subject = SUBJECTS.find(s => [s.id, s.name.toLowerCase()].includes(r.subject.toLowerCase()))?.id;
    if (!subject) return problems.push(`row ${i + 2}: unknown subject "${r.subject}"`);
    if (!/^(\d{4}|practice-\d+)$/.test(r.year)) return problems.push(`row ${i + 2}: year "${r.year}" should look like 2020`);
    const options = [r.a, r.b, r.c, r.d, r.e ?? ''];
    while (options.length && !options.at(-1)) options.pop();
    const q = { number: Number(r.number), question: r.question, options, answer: r.answer.toUpperCase() };
    for (const k of ['explanation', 'passage', 'image']) if (r[k]) q[k] = r[k];
    const key = `${subject}/${r.year}`;
    if (!papers.has(key)) papers.set(key, []);
    papers.get(key).push(q);
  });
  for (const [key, questions] of papers) {
    problems.push(...validateQuestions(questions).map(p => `${key}: ${p}`));
    questions.sort((a, b) => a.number - b.number);
  }
  if (!papers.size && !problems.length) problems.push('no rows found');
  if (problems.length) throw new Error(problems.join('\n  '));
  return papers;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error('Usage: npm run import -- file.csv'); process.exit(1); }
  for (const file of files) {
    let papers;
    try { papers = convert(readFileSync(file, 'utf8')); }
    catch (e) { console.error(`${file} was not imported:\n  ${e.message}`); process.exitCode = 1; continue; }
    for (const [key, questions] of papers) {
      const [subject, year] = key.split('/');
      const dir = join(import.meta.dirname, '..', 'content', 'questions', subject);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${year}.json`), JSON.stringify(questions, null, 1));
      console.log(`${key}: ${questions.length} questions`);
    }
  }
  console.log('Restart the server to load new questions.');
}
