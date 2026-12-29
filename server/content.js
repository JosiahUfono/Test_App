import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export const SUBJECTS = [
  ['english', 'English'],
  ['mathematics', 'Mathematics'],
  ['biology', 'Biology'],
  ['chemistry', 'Chemistry'],
  ['physics', 'Physics'],
  ['economics', 'Economics'],
  ['government', 'Government'],
  ['accounts', 'Accounts'],
  ['literature', 'Literature in English'],
  ['health', 'Health Education'],
  ['agric', 'Agricultural Science'],
  ['furthermaths', 'Further Mathematics'],
].map(([id, name]) => ({ id, name }));

const FREE_ENGLISH_SETS = 2;
const isYear = id => /^\d{4}$/.test(id);

/** Returns a list of problems; an empty list means the questions are usable. */
export function validateQuestions(questions) {
  if (!Array.isArray(questions) || !questions.length) return ['no questions found'];
  const problems = [];
  const seen = new Set();
  questions.forEach((q, i) => {
    const at = `question ${q.number ?? `#${i + 1}`}`;
    if (!Number.isInteger(q.number) || q.number < 1) problems.push(`${at}: number must be a whole number`);
    if (seen.has(q.number)) problems.push(`${at}: number is used twice`);
    seen.add(q.number);
    if (!q.question) problems.push(`${at}: question text is empty`);
    const n = q.options?.length ?? 0;
    if (n < 2 || n > 5 || q.options.some(o => !o)) problems.push(`${at}: needs 2 to 5 options with none left blank`);
    if (!/^[A-E]$/.test(q.answer) || q.answer.charCodeAt(0) - 65 >= n) problems.push(`${at}: answer must be the letter of one of its options`);
  });
  return problems;
}

/** Loads content/questions/<subject>/<year>.json. Years sort newest first, practice sets after them. */
export function loadContent(dir) {
  const bodies = new Map();
  const subjects = SUBJECTS.map(({ id, name }) => {
    const folder = join(dir, 'questions', id);
    const ids = existsSync(folder)
      ? readdirSync(folder).filter(f => /^[a-z0-9-]+\.json$/.test(f)).map(f => f.slice(0, -5))
      : [];
    ids.sort((a, b) => isYear(b) - isYear(a) || (isYear(a) ? b - a : a.localeCompare(b, 'en', { numeric: true })));
    const sets = ids.map((set, i) => {
      const questions = JSON.parse(readFileSync(join(folder, `${set}.json`), 'utf8'));
      const problems = validateQuestions(questions);
      if (problems.length) throw new Error(`${id}/${set}.json: ${problems.join('; ')}`);
      const body = Buffer.from(JSON.stringify(questions));
      const free = id === 'english' && i < FREE_ENGLISH_SETS;
      bodies.set(`${id}/${set}`, { body, free, subject: id });
      return {
        id: set,
        label: isYear(set) ? set : set.replace(/^practice-/, 'Practice '),
        count: questions.length,
        bytes: body.length,
        version: createHash('sha256').update(body).digest('hex').slice(0, 12),
        free,
      };
    });
    return { id, name, sets };
  });
  return { subjects, bodies, notes: readFileSync(join(dir, 'notes.json')) };
}
