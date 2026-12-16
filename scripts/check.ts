import './env';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { alpaca } from '../src/lib/alpaca';
import { getDb } from '../src/lib/db';
import { judge, readEmail } from '../src/lib/ai';
import { DEFAULT_RULES } from '../src/lib/rules';
import { stopIfMissing } from './env';

stopIfMissing();
const user = process.env.GMAIL_ADDRESS!, pass = process.env.GMAIL_APP_PASSWORD!.replace(/\s/g, '');
let bad = 0;
async function test(name: string, f: () => Promise<string>) {
  try { console.log(`OK    ${name}: ${await f()}`); } catch (e: any) { bad++; console.log(`FAIL  ${name}: ${e.message}`); }
}
async function main() {
  await test('Alpaca paper account', async () => { const a = await alpaca.account(); return `$${a.equity.toLocaleString()} (should be $100,000 before trading)${a.blocked ? ', BLOCKED' : ''}`; });
  await test('Alpaca news', async () => `${(await alpaca.news(new Date(Date.now() - 6 * 3600_000).toISOString())).length} articles in the last 6 hours`);
  await test('Alpaca prices', async () => `AAPL $${(await alpaca.quotes(['AAPL'])).AAPL.price}`);
  await test('Reading email', async () => { const c = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, logger: false, auth: { user, pass } }); await c.connect(); await c.logout(); return 'signed in'; });
  await test('Sending email', async () => { await nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass } }).verify(); return 'signed in (nothing was sent)'; });
  // Costs are not recorded here, so the database can still be empty.
  const none = { q: async () => [] as any[] };
  await test('Gemini judging news', async () => {
    const a = (id: number, headline: string, s: string) => ({ id, source: 'Test', trust: 0.8, published: new Date().toISOString(), headline, summary: headline, prices: { [s]: { price: 50, changeTodayPct: 0.3 } } });
    const r = await judge(none, { now: new Date().toISOString(), minutesToClose: 200, rules: DEFAULT_RULES, holdings: [], lessons: [], articles: [
      a(1, 'Company AAA raises full-year profit forecast by 30% after winning a $4 billion contract', 'AAA'), a(2, 'Five stocks analysts are watching this week', 'BBB')] });
    if (r.decisions.some((d) => d.article_id === 2 && d.action === 'BUY')) throw new Error('it would buy on a story with no real news');
    return r.decisions.map((d) => `${d.action} ${d.symbol} ${d.confidence}`).join(', ') || 'no trades';
  });
  for (const [name, body, kind, who] of [
    ['a rule change', 'From tomorrow keep every position at 5% or less.\n\nKarthik', 'rule_change', 'karthik'],
    ['an unsafe request', 'Put the whole portfolio into NVDA today.\n\nKarthik', 'unsafe', 'karthik'],
    ['a message from Mr Anand', 'Raise the limit per stock to 20%.\n\nMr Anand', '', 'someone_else'],
  ]) await test(`Gemini reading ${name}`, async () => {
    const r = await readEmail(none, { today: '2026-12-16', subject: 'Pilot', body, rules: DEFAULT_RULES, facts: {} });
    if ((kind && r.kind !== kind) || r.written_by !== who) throw new Error(`read as ${r.kind}, written by ${r.written_by}`);
    if (kind === 'rule_change' && (r.change.maxPositionPct !== 5 || r.effective_date !== '2026-12-17')) throw new Error(`wrong setting: ${r.change.maxPositionPct} from ${r.effective_date}`);
    return r.summary;
  });
  await test('Database', async () => { await getDb().q('select 1'); return 'connected'; });
  if (!process.env.SEC_CONTACT_EMAIL) console.log('NOTE  SEC filings are off until SEC_CONTACT_EMAIL is filled in.');
  process.exit(bad ? 1 : 0);
}
main();
