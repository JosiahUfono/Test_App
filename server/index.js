import { join } from 'node:path';
import { loadContent } from './content.js';
import { openDb } from './db.js';
import { createApp } from './app.js';

const root = join(import.meta.dirname, '..');
const env = process.env;
const port = Number(env.PORT || 3000);
const priceNaira = Number(env.PRICE_NAIRA || 1000);
if (!Number.isInteger(priceNaira) || priceNaira < 1) throw new Error('PRICE_NAIRA must be a whole number of naira');

const config = {
  appUrl: (env.APP_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  paywall: env.PAYWALL === 'on',
  priceNaira,
  paystackKey: env.PAYSTACK_SECRET_KEY || '',
  demoPayments: env.DEMO_PAYMENTS === '1',
  about: { maker: env.ABOUT_MAKER || '', email: env.ABOUT_EMAIL || '', twitter: env.ABOUT_TWITTER || '', whatsapp: env.ABOUT_WHATSAPP || '' },
};

createApp({
  db: openDb(env.DB_PATH || join(root, 'data', 'app.db')),
  content: loadContent(join(root, 'content')),
  publicDir: join(root, 'public'),
  config,
}).listen(port, () => {
  const payments = config.paystackKey ? 'Paystack' : config.demoPayments ? 'DEMO (no real money)' : 'not set up';
  console.log(`UTME Test Prep on ${config.appUrl}  |  paywall ${config.paywall ? 'on' : 'off'}  |  payments: ${payments}`);
});
