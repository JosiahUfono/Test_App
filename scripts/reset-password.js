// Usage: npm run reset-password -- <username>
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { hashPassword, openDb } from '../server/db.js';

const username = process.argv[2];
if (!username) { console.error('Usage: npm run reset-password -- <username>'); process.exit(1); }
const db = openDb(process.env.DB_PATH || join(import.meta.dirname, '..', 'data', 'app.db'));
const user = db.prepare('SELECT id, username FROM users WHERE username = ?').get(username);
if (!user) { console.error(`No user called ${username}`); process.exit(1); }
const password = randomBytes(9).toString('base64url');
db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashPassword(password), user.id);
db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
console.log(`New password for ${user.username}: ${password}`);
