import type { Broker } from './alpaca';
import type { Db } from './db';
import type { Mailer } from './mail';
import type { Market } from './engine';
import { loadRules } from './engine';
import { PILOT_START, START_EQUITY, TARGET_TRADES, dueDate } from './rules';
import { MIN, etDate, longDate } from './time';

export const usd = (n: number, d = 2) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
export const signed = (n: number, d = 2) => (n > 0 ? '+' : '') + usd(n, d);
export const pct = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
const shares = (n: number) => `${n} share${n === 1 ? '' : 's'}`;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Which report is due now, if any: one before each market open, and one when the pilot has ended. */
export function reportDue(m: Market, now: Date, pilotEnd: string): { key: string; final: boolean; late: boolean } | null {
  if (!m.opensAt || !m.closesAt || m.today < PILOT_START) return null;
  const t = now.getTime();
  const last = m.days.filter((d) => d <= pilotEnd).at(-1);
  if (m.today === last && t >= m.closesAt.getTime() + 5 * MIN) return { key: `final:${m.today}`, final: true, late: false };
  if (m.today > pilotEnd) return null;
  if (t >= m.opensAt.getTime() - 60 * MIN && t < m.closesAt.getTime()) return { key: `open:${m.today}`, final: false, late: t >= m.opensAt.getTime() };
  return null;
}

export async function buildReport(db: Db, broker: Broker, m: Market, o: { final: boolean; late: boolean }) {
  const rules = await loadRules(db);
  const acct = await broker.account();
  const pos = Object.fromEntries((await broker.positions()).map((p) => [p.symbol, p]));
  const [prev] = await db.q(`select at from al.reports order by at desc limit 1`);
  const since = new Date(prev?.at ?? `${PILOT_START}T00:00:00Z`).toISOString();
  const bought = await db.q(`select t.*, s.name as source_name from al.trades t join al.sources s on s.key=t.source_key where parent_id is null and buy_at >= $1::timestamptz order by buy_at`, [since]);
  const sold = await db.q(`select * from al.trades where status='closed' and sell_at >= $1::timestamptz order by sell_at`, [since]);
  const held = await db.q(`select * from al.trades where status in ('open','selling') order by buy_at`);
  const [scan] = await db.q(`select coalesce(sum(read_count),0)::int as n from al.scans where at > $1::timestamptz`, [since]);
  const [lastScan] = await db.q(`select summary from al.scans where at > $1::timestamptz order by at desc limit 1`, [since]);
  const close = await db.q(`select symbol, outcome from al.decisions where at > $1::timestamptz and outcome like 'Not bought%' order by score desc limit 3`, [since]);
  const changes = await db.q(`select summary, effective_date, applied_at from al.rule_changes where at > $1::timestamptz order by id`, [since]);
  const ignored = await db.q(`select subject, outcome from al.emails where direction='in' and at > $1::timestamptz and (outcome like 'Not followed%' or outcome like 'Declined%') order by at`, [since]);
  const [others] = await db.q(`select count(*)::int as n from al.emails where outcome like 'From another sender%' and at >= $1::timestamptz`, [since]);
  const [cost] = await db.q(`select coalesce(sum(usd),0)::float8 as usd from al.costs where at > $1::timestamptz`, [since]);
  const [done] = await db.q(`select count(*)::int as n, count(*) filter (where pnl>0)::int as wins from al.trades where status='closed' and parent_id is null`);
  const gain = acct.equity - START_EQUITY;

  type Item = { head: string; lines: string[]; link?: string };
  const sections: { title: string; intro?: string; items: Item[] }[] = [];

  sections.push({
    title: 'Where the portfolio stands', items: [], intro:
      `The portfolio is worth ${usd(acct.equity)}, ${gain === 0 ? 'unchanged from' : `${signed(gain)} (${pct((gain / START_EQUITY) * 100)}) against`} the starting ${usd(START_EQUITY, 0)}. ` +
      `Cash is ${usd(acct.cash)}. ${done.n} trade${done.n === 1 ? ' has' : 's have'} been completed, ${done.wins} at a profit. The committee asked for at least ${TARGET_TRADES}.`,
  });
  const none = scan.n
    ? `Nothing was bought. The system read ${scan.n} articles. ${lastScan?.summary ?? ''}${close.length ? ` Closest calls: ${close.map((c) => `${c.symbol} (${c.outcome.replace('Not bought: ', '')})`).join('; ')}.` : ''}`
    : 'Nothing was bought, because there has been no market session with news to act on since the last report.';
  sections.push({
    title: 'Bought', intro: bought.length ? undefined : none,
    items: bought.map((t) => ({
      head: `${t.symbol}: ${shares(t.qty)} at ${usd(t.buy_price)} (${usd(t.qty * t.buy_price, 0)})`,
      lines: [t.reason, `News: ${t.headline} (${t.source_name})`], link: t.url,
    })),
  });
  sections.push({
    title: 'Sold', intro: sold.length ? undefined : 'Nothing was sold.',
    items: sold.map((t) => ({
      head: `${t.symbol}: ${shares(t.qty)} at ${usd(t.sell_price)}, result ${signed(t.pnl)} (${pct((t.sell_price / t.buy_price - 1) * 100)})`,
      lines: [`Why sold: ${t.exit_reason}`, `Bought on: ${t.headline}`], link: t.url,
    })),
  });
  sections.push({
    title: 'Still held from earlier trades', intro: held.length ? undefined : 'Nothing is held at present.',
    items: held.map((t) => {
      const p = pos[t.symbol]?.price;
      return {
        head: `${t.symbol}: ${shares(t.qty)}${p ? `, ${signed((p - t.buy_price) * t.qty)} (${pct((p / t.buy_price - 1) * 100)}) so far` : ''}`,
        lines: [`To be sold by ${longDate(dueDate(etDate(new Date(t.buy_at)), t.hold_days, rules, m.days))}`],
      };
    }),
  });
  if (changes.length) sections.push({
    title: 'Changes you asked for',
    items: changes.map((c) => ({ head: c.summary, lines: [c.applied_at ? 'In force.' : `Starts on ${longDate(c.effective_date)}.`] })),
  });
  if (ignored.length || others.n) sections.push({ title: 'Emails not acted on',
    intro: others.n ? `${others.n} email${others.n === 1 ? '' : 's'} came from other senders. The system did not open or follow ${others.n === 1 ? 'it' : 'them'}, because only you can change the pilot.` : undefined, items: ignored.map((e) => ({ head: `"${e.subject}"`, lines: [e.outcome] })) });
  sections.push({ title: 'Running cost', items: [], intro: `${usd(cost.usd)} of AI use since the last report, at list prices. The other services are on free plans.` });

  const title = o.final ? 'Anchorline pilot: final report' : 'Anchorline pilot: daily report';
  const subject = `${title}, ${longDate(m.today)}`;
  const opening = o.final ? 'The pilot has ended. This is the closing report.' : o.late ? 'This report is later than usual: the market is already open.' : 'This is the report before tonight\'s US market open.';
  const site = process.env.APP_URL;
  const foot = `${site ? `Full record: ${site}\n` : ''}Paper trading only. No real money is involved.`;

  const text = [`Karthik,`, opening, ...sections.map((s) =>
    [s.title.toUpperCase(), s.intro, ...s.items.map((i) => [`- ${i.head}`, ...i.lines.map((l) => `  ${l}`), ...(i.link ? [`  ${i.link}`] : [])].join('\n'))].filter(Boolean).join('\n')), foot].join('\n\n');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1d2733;max-width:620px"><p>Karthik,</p><p>${esc(opening)}</p>${sections.map((s) =>
    `<h3 style="font-size:16px;margin:24px 0 6px">${esc(s.title)}</h3>${s.intro ? `<p style="margin:0 0 8px">${esc(s.intro)}</p>` : ''}${s.items.map((i) =>
      `<p style="margin:0 0 12px"><b>${esc(i.head)}</b>${i.lines.map((l) => `<br>${esc(l)}`).join('')}${i.link ? `<br><a href="${esc(i.link)}">Read the news</a>` : ''}</p>`).join('')}`).join('')}<p style="color:#5b6775;font-size:13px;margin-top:24px">${esc(foot).replace(/\n/g, '<br>')}</p></div>`;
  return { subject, text, html };
}

export async function sendReportIfDue(db: Db, broker: Broker, mailer: Mailer, m: Market, now: Date, log: string[]) {
  const rules = await loadRules(db);
  const due = reportDue(m, now, rules.pilotEnd);
  if (!due || (await db.q(`select 1 from al.reports where key=$1`, [due.key])).length) return;
  const r = await buildReport(db, broker, m, due);
  await mailer.send({ subject: r.subject, text: r.text, html: r.html });
  await db.q(`insert into al.reports (key, at, subject, body) values ($1,$2::timestamptz,$3,$4) on conflict (key) do nothing`, [due.key, now.toISOString(), r.subject, r.text]);
  await db.q(`insert into al.emails (direction, subject, body, outcome) values ('out',$1,$2,'Report sent')`, [r.subject, r.text]);
  log.push(`Report sent: ${r.subject}`);
}
