import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_RULES, applyRuleChange, dueDate, exitReason, sizeBuy, updateTrust } from '@/lib/rules';
import { etToUtc } from '@/lib/time';
import { handleMail, newText, senderVerified } from '@/lib/mail';
import { isStoryLink, publisher, mainDocument, parseRss, parseSecFeed, tickersIn } from '@/lib/news';
import { getSetting, setSetting, type Db } from '@/lib/db';
import { tick } from '@/lib/tick';
import { loadRules } from '@/lib/engine';
import { FakeBroker, FakeMailer, DAYS, addArticle, buyAll, freshDb, noChange } from './fakes';

process.env.KARTHIK_EMAIL = 'boss@firm.test';
process.env.GMAIL_ADDRESS = 'bot@gmail.com';
const OK = 'mx.google.com; dkim=pass header.i=@firm.test header.s=x; spf=pass smtp.mailfrom=boss@firm.test';
const NOW = new Date('2026-12-16T15:00:00Z'); // Wednesday, 10:00 in New York
const names = Array.from({ length: 20 }, (_, i) => `S${String.fromCharCode(65 + i)}`);
const px = () => Object.fromEntries(names.map((n) => [n, 50]));

describe('limits', () => {
  it('never sizes above the cap or into the cash reserve', () => {
    for (const cash of [100000, 20000, 6000, 5000, 0])
      for (const score of [50, 70, 95]) {
        const q = sizeBuy({ equity: 100000, cash, reserved: 0, price: 37, score, rules: DEFAULT_RULES });
        expect(q * 37).toBeLessThanOrEqual(8000);
        expect(q === 0 || cash - q * 37 >= 5000).toBe(true);
      }
    expect(sizeBuy({ equity: 100000, cash: 12000, reserved: 7000, price: 10, score: 90, rules: DEFAULT_RULES })).toBe(0);
  });
  it('sells by the third trading day, over a weekend and at the pilot end', () => {
    expect(dueDate('2026-12-14', 3, DEFAULT_RULES, DAYS)).toBe('2026-12-16');
    expect(dueDate('2026-12-11', 3, DEFAULT_RULES, DAYS)).toBe('2026-12-15');
    expect(dueDate('2026-12-17', 3, DEFAULT_RULES, DAYS)).toBe('2026-12-18');
    expect(dueDate('2026-12-14', 3, { ...DEFAULT_RULES, maxHoldDays: 2 }, DAYS)).toBe('2026-12-15');
  });
  it('gives the right exit reasons', () => {
    const x = { buyPrice: 100, buyDate: '2026-12-15', holdDays: 2, today: '2026-12-16', minutesToClose: 200, tradingDays: DAYS, rules: DEFAULT_RULES };
    expect(exitReason({ ...x, price: 101 })).toBeNull();
    expect(exitReason({ ...x, price: 96.9 })).toMatch(/loss limit/);
    expect(exitReason({ ...x, price: 106.1 })).toMatch(/profit target/);
    expect(exitReason({ ...x, price: 101, minutesToClose: 40 })).toMatch(/holding period/);
    expect(exitReason({ ...x, price: 101, today: '2026-12-17' })).toMatch(/ended/);
  });
  it('holds extreme requests to the safety bounds and says so', () => {
    const r = applyRuleChange(DEFAULT_RULES, { ...noChange, maxPositionPct: 100, minCashPct: 0 });
    expect(r.rules.maxPositionPct).toBe(25); expect(r.rules.minCashPct).toBe(1); expect(r.limited).toHaveLength(2);
  });
  it('trusts a losing source less', () => expect(updateTrust(0.75, false)).toBeLessThan(0.75));
  it('converts New York time in winter and summer', () => {
    expect(etToUtc('2026-12-16', '09:30').toISOString()).toBe('2026-12-16T14:30:00.000Z');
    expect(etToUtc('2026-07-01', '16:00').toISOString()).toBe('2026-07-01T20:00:00.000Z');
  });
});

describe('news parsing', () => {
  it('keeps links that lead to a story, and separates publishers', () => {
    expect(isStoryLink('https://www.businesswire.com/newsroom/industry/retail')).toBe(false); expect(isStoryLink('https://www.benzinga.com/')).toBe(false);
    expect(isStoryLink('https://www.globenewswire.com/news-release/2026/12/16/3422599/0/en/bel-fuse.html')).toBe(true);
    expect(publisher('https://www.benzinga.com/news/1').key).toBe('benzinga'); expect(publisher('https://www.marketscreener.com/x').key).toBe('marketscreener.com');
  });
  it('finds tickers', () => expect(tickersIn('Acme (NYSE: ACM) and Beta (Nasdaq: BETA)')).toEqual(['ACM', 'BETA']));
  it('reads RSS', () => expect(parseRss('<rss><channel><item><title>A &amp; B</title><link>https://x.y/1</link><description><![CDATA[<p>Hi</p>]]></description><pubDate>Wed, 16 Dec 2026 15:40:00 +0000</pubDate></item></channel></rss>', 'fed')[0]).toMatchObject({ headline: 'A & B', summary: 'Hi', url: 'https://x.y/1' }));
  it('reads the SEC feed and filing page', () => {
    const f = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>8-K - ACME CORP (0000012345) (Filer)</title><link rel="alternate" type="text/html" href="https://www.sec.gov/a-index.htm"/><summary type="html">&lt;b&gt;Filed:&lt;/b&gt; 2026-12-16 &lt;br&gt;Item 2.02: Results of Operations &lt;br&gt;Item 9.01: Exhibits</summary><updated>2026-12-16T09:05:00-05:00</updated></entry></feed>`;
    const [a] = parseSecFeed(f, { '12345': 'ACM' });
    expect(a).toMatchObject({ symbols: ['ACM'], url: 'https://www.sec.gov/a-index.htm' }); expect(a.headline).toContain('Results of Operations');
    expect(mainDocument('<tr><td>1</td><td><a href="/ix?doc=/A/main.htm">main.htm</a></td><td>8-K</td></tr><tr><td><a href="/A/ex99.htm">x</a></td><td>EX-99.1</td></tr>')).toBe('/A/ex99.htm');
  });
});

describe('sender check', () => {
  it('accepts a real sender and rejects forgeries', () => {
    expect(senderVerified('boss@firm.test', OK)).toBe(true);
    expect(senderVerified('boss@firm.test', 'mx.google.com; dkim=pass header.i=@evil.test; spf=pass smtp.mailfrom=a@evil.test; dmarc=fail header.from=firm.test')).toBe(false);
    expect(senderVerified('boss@firm.test', 'mx.google.com; spf=pass smtp.mailfrom=a@firm.test.evil.com')).toBe(false);
    expect(senderVerified('boss@firm.test', 'evil.test; dkim=pass header.i=@firm.test')).toBe(false);
  });
  it('drops quoted text', () => expect(newText('Cap is 5%.\n\nOn Wed, 16 Dec 2026 at 19:00, Bot <bot@x.y>\nwrote:\n> old')).toBe('Cap is 5%.'));
});

describe('the pilot, end to end', () => {
  let db: Db, b: FakeBroker, mailer: FakeMailer;
  const run = (o: any = {}) => tick({ db, broker: b, mailer, judge: buyAll(), collect: async () => ({ added: 0, problems: [] }), now: NOW, settleMs: 0, ...o });
  const rows = (s = '') => db.q(`select * from al.trades ${s} order by id`);
  beforeEach(async () => { db = await freshDb(); b = new FakeBroker(px()); mailer = new FakeMailer(); });

  it('buys on news within every limit, with a reason and a link', async () => {
    for (const n of names) await addArticle(db, n);
    const r = await run(); expect(r.ok, r.log.join()).toBe(true);
    const t = await rows(`where status='open'`);
    expect(t.length).toBeGreaterThan(8); expect(t.length).toBeLessThanOrEqual(14);
    expect(b.cash).toBeGreaterThanOrEqual(5000);
    for (const x of t) { expect(x.qty * 50).toBeLessThanOrEqual(10000); expect(x.reason).toBeTruthy(); expect(x.url).toMatch(/^https/); }
    const before = Object.keys(b.orders).length; await run();
    expect(Object.keys(b.orders).length).toBe(before);
  });
  it('does not buy when confidence is low, and records why', async () => {
    await addArticle(db, 'SA'); await run({ judge: buyAll(60) });
    expect(await rows()).toHaveLength(0);
    expect((await db.q(`select outcome from al.decisions`))[0].outcome).toMatch(/below 50/);
  });
  it('sells on the due day, records profit and lowers trust after a loss', async () => {
    await addArticle(db, 'SA'); await addArticle(db, 'SB', 'prnewswire'); await run();
    b.px.SA = 49; b.px.SB = 51; b.clock = new Date('2026-12-17T20:30:00Z');
    const r = await run({ now: b.clock }); expect(r.ok, r.log.join()).toBe(true);
    const [x, y] = await rows();
    expect([x.status, y.status]).toEqual(['closed', 'closed']); expect(x.pnl).toBeCloseTo(-x.qty); expect(y.pnl).toBeCloseTo(y.qty);
    const t = Object.fromEntries((await db.q(`select * from al.sources`)).map((s) => [s.key, s]));
    expect(t.benzinga.trust).toBeLessThan(0.75); expect(t.prnewswire.trust).toBeGreaterThan(0.7);
  });
  it('closes everything on the last day and opens nothing late', async () => {
    await addArticle(db, 'SA', 'sec', '2026-12-18T14:00:00Z'); b.clock = new Date('2026-12-18T15:00:00Z'); await run({ now: b.clock });
    await addArticle(db, 'SB', 'sec', '2026-12-18T20:00:00Z'); b.clock = new Date('2026-12-18T20:20:00Z'); await run({ now: b.clock });
    const t = await rows(); expect(t).toHaveLength(1); expect(t[0].status).toBe('closed');
  });
  it('recovers when an order is refused or only part filled', async () => {
    await addArticle(db, 'SA'); b.failSubmit = true; await run();
    expect((await rows())[0].status).toBe('failed');
    b.failSubmit = false; b.fill = false; await addArticle(db, 'SB'); await run();
    const buy = Object.values(b.orders)[0]; b.fillOrder(buy, 10, 'canceled'); await run();
    expect((await rows(`where symbol='SB'`))[0]).toMatchObject({ status: 'open', qty: 10 });
    b.px.SB = 40; await run(); b.fillOrder(Object.values(b.orders)[1], 4, 'expired'); b.fill = true; await run();
    const s = await rows(`where symbol='SB'`);
    expect(s.every((x) => x.status === 'closed')).toBe(true); expect(s.reduce((a, x) => a + x.qty, 0)).toBe(10); expect(b.pos.SB).toBe(0);
  });
  it('trims holdings when the cap is lowered', async () => {
    await addArticle(db, 'SA'); await run();
    await setSetting(db, 'rules', { maxPositionPct: 4 }); await run();
    expect(b.pos.SA * 50).toBeLessThanOrEqual(4000); expect(b.pos.SA).toBeGreaterThan(0);
    expect((await rows(`where parent_id is null and status='closed'`))).toHaveLength(0);
  });

  const mail = (o: any) => ({ messageId: String(Math.random()), from: 'boss@firm.test', subject: 'Pilot', text: 'x', auth: OK, automatic: false, date: NOW.toISOString(), ...o });
  const reading = (o: any = {}) => async () => ({ written_by: 'karthik', kind: 'rule_change', summary: 'Cap at 5%', effective_date: null, change: { ...noChange, maxPositionPct: 5 }, reply: 'Done.', ...o }) as any;
  it("follows Karthik's change once, and no one else's", async () => {
    mailer.inbox = [mail({ from: 'owner@firm.test' }), mail({ auth: 'mx.google.com; spf=fail' })];
    await handleMail(db, mailer, NOW, [], reading());
    expect((await loadRules(db)).maxPositionPct).toBe(10); expect(mailer.sent).toHaveLength(0);
    mailer.inbox.push(mail({})); await handleMail(db, mailer, NOW, [], reading()); await handleMail(db, mailer, NOW, [], reading());
    expect((await loadRules(db)).maxPositionPct).toBe(5); expect(mailer.sent).toHaveLength(1);
  });
  it('declines unsafe emails and ones written by someone else', async () => {
    mailer.inbox = [mail({})]; await handleMail(db, mailer, NOW, [], reading({ kind: 'unsafe' }));
    mailer.inbox = [mail({})]; await handleMail(db, mailer, NOW, [], reading({ written_by: 'someone_else' }));
    expect((await loadRules(db)).maxPositionPct).toBe(10); expect(mailer.sent[0].text).toMatch(/have not done this/);
  });
  it('waits for a later start date', async () => {
    mailer.inbox = [mail({})]; await handleMail(db, mailer, NOW, [], reading({ effective_date: '2026-12-17' }));
    expect((await loadRules(db)).maxPositionPct).toBe(10);
    await run({ now: new Date('2026-12-17T15:00:00Z') }); expect((await loadRules(db)).maxPositionPct).toBe(5);
  });
  it('sells what Karthik asks to sell, and nothing bought later', async () => {
    await addArticle(db, 'SA'); await run();
    await db.q(`update al.trades set created_at = now() - interval '1 hour'`);
    mailer.inbox = [mail({})]; await handleMail(db, mailer, NOW, [], reading({ change: { ...noChange, sellNow: ['*'] } }));
    await run(); await run();
    expect((await rows())[0]).toMatchObject({ status: 'closed' }); expect(await getSetting(db, 'sell_now', null)).toEqual([]);
  });
  it('sends one report before the open, one at the end, and reports a quiet day', async () => {
    b.open = false; const pre = new Date('2026-12-17T14:00:00Z');
    await run({ now: pre }); await run({ now: pre });
    expect(mailer.sent).toHaveLength(1); expect(mailer.sent[0].text).toContain('Nothing was bought');
    await run({ now: new Date('2026-12-18T21:10:00Z') }); expect(mailer.sent[1].subject).toContain('final report');
    await run({ now: new Date('2026-12-21T14:00:00Z') }); expect(mailer.sent).toHaveLength(2);
  });
  it('tells Karthik the next evening what was bought, why, and links the news', async () => {
    await addArticle(db, 'SA'); await run(); b.open = false; await run({ now: new Date('2026-12-17T14:00:00Z') });
    const t = mailer.sent.at(-1)!.text;
    expect(t).toMatch(/SA: \d+ shares at \$50\.00/); expect(t).toContain('raised its forecast by 20%'); expect(t).toContain('https://example.com/SA');
  });
  it('does nothing while switched off', async () => {
    await setSetting(db, 'trading_on', false); await addArticle(db, 'SA'); await run(); expect(await rows()).toHaveLength(0); expect(mailer.sent).toHaveLength(0);
  });
});
