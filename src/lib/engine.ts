import type { Broker, Day, Quote } from './alpaca';
import type { Judgement, JudgeInput } from './ai';
import { getSetting, setSetting, type Db } from './db';
import { MACRO_FUNDS } from './news';
import { DEFAULT_RULES, PILOT_START, exitReason, scoreOf, sizeBuy, updateTrust, type Rules } from './rules';
import { MIN, etDate, etToUtc } from './time';

export interface Ctx { db: Db; broker: Broker; now: Date; judge: (db: Db, i: JudgeInput) => Promise<Judgement>; log: string[] }
export interface Market { open: boolean; today: string; days: string[]; opensAt: Date | null; closesAt: Date | null; minutesToClose: number; prevClose: Date }

export const loadRules = async (db: Db): Promise<Rules> => ({ ...DEFAULT_RULES, ...(await getSetting<Partial<Rules>>(db, 'rules', {})) });

export async function market(ctx: Ctx): Promise<Market> {
  const today = etDate(ctx.now);
  const shift = (n: number) => etDate(new Date(ctx.now.getTime() + n * 86400_000));
  const cal: Day[] = await ctx.broker.calendar(shift(-14), shift(21));
  const t = cal.find((d) => d.date === today);
  const prev = cal.filter((d) => d.date < today).at(-1)!;
  const closesAt = t ? etToUtc(today, t.close) : null;
  return {
    open: await ctx.broker.isOpen(), today, days: cal.map((d) => d.date),
    opensAt: t ? etToUtc(today, t.open) : null, closesAt,
    minutesToClose: closesAt ? (closesAt.getTime() - ctx.now.getTime()) / MIN : 0,
    prevClose: etToUtc(prev.date, prev.close),
  };
}

const DEAD = ['canceled', 'expired', 'rejected', 'done_for_day'];

/** Splits part of a holding into its own row, so each row is bought once and sold once. */
async function split(db: Db, id: number, part: number): Promise<number> {
  const [row] = await db.q(
    `insert into al.trades (symbol, qty, status, article_id, source_key, headline, url, reason, confidence, score, hold_days, created_at,
       buy_cid, buy_order_id, buy_price, buy_at, est_price, sell_attempts, parent_id)
     select symbol, $2, 'open', article_id, source_key, headline, url, reason, confidence, score, hold_days, created_at,
       buy_cid, buy_order_id, buy_price, buy_at, est_price, sell_attempts, coalesce(parent_id, id)
     from al.trades where id=$1 returning id`, [id, part]);
  await db.q(`update al.trades set qty = qty - $2 where id=$1`, [id, part]);
  return row.id;
}

async function closeTrade(db: Db, t: any, price: number, at: string) {
  const pnl = (price - t.buy_price) * t.qty;
  await db.q(`update al.trades set status='closed', sell_price=$2, sell_at=$3::timestamptz, pnl=$4 where id=$1`, [t.id, price, at, pnl]);
}

/** Brings our records in line with what the broker says happened. */
export async function sync({ db, broker, now }: Ctx) {
  for (const t of await db.q(`select * from al.trades where status='buying' order by id`)) {
    const o = await broker.orderByClientId(t.buy_cid);
    if (!o) { await db.q(`update al.trades set status='failed', note='The broker has no such order' where id=$1`, [t.id]); continue; }
    if (o.status === 'filled' || (DEAD.includes(o.status) && o.filledQty > 0))
      await db.q(`update al.trades set status='open', qty=$2, buy_price=$3, buy_at=$4::timestamptz, buy_order_id=$5 where id=$1`,
        [t.id, o.filledQty, o.filledPrice, o.filledAt ?? now.toISOString(), o.id]);
    else if (DEAD.includes(o.status)) await db.q(`update al.trades set status='failed', note=$2 where id=$1`, [t.id, `Order ${o.status}`]);
  }
  for (const t of await db.q(`select * from al.trades where status='selling' order by id`)) {
    const o = await broker.orderByClientId(t.sell_cid);
    if (!o) { await db.q(`update al.trades set status='open' where id=$1`, [t.id]); continue; }
    const done = o.status === 'filled', dead = DEAD.includes(o.status);
    if (!done && !dead) continue;
    if (done || o.filledQty >= t.qty) await closeTrade(db, t, o.filledPrice!, o.filledAt ?? now.toISOString());
    else {
      if (o.filledQty > 0) {
        const child = await split(db, t.id, o.filledQty);
        await db.q(`update al.trades set sell_cid=$2, exit_reason=$3 where id=$1`, [child, t.sell_cid, t.exit_reason]);
        await closeTrade(db, { ...t, id: child, qty: o.filledQty }, o.filledPrice!, o.filledAt ?? now.toISOString());
      }
      await db.q(`update al.trades set status='open' where id=$1`, [t.id]);
    }
  }
}

/** After a trade closes, its source gains or loses trust. */
export async function learn({ db }: Ctx) {
  for (const t of await db.q(`select * from al.trades where status='closed' and not learned order by sell_at`)) {
    if (!t.parent_id) {
      const [s] = await db.q(`select trust from al.sources where key=$1`, [t.source_key]);
      const won = t.pnl > 0, after = updateTrust(s.trust, won);
      await db.q(`update al.sources set trust=$2, wins=wins+$3::int, losses=losses+$4::int, updated_at=now() where key=$1`, [t.source_key, after, won ? 1 : 0, won ? 0 : 1]);
      await db.q(`insert into al.trust_log (source_key, trade_id, before, after, note) values ($1,$2,$3,$4,$5)`,
        [t.source_key, t.id, s.trust, after, `${t.symbol} ${won ? 'made' : 'lost'} $${Math.abs(t.pnl).toFixed(2)}`]);
    }
    await db.q(`update al.trades set learned=true where id=$1`, [t.id]);
  }
}

async function sell({ db, broker, log }: Ctx, t: any, reason: string) {
  const cid = `anch-s-${t.id}-${t.sell_attempts + 1}-${t.buy_cid.slice(-6)}`;
  await db.q(`update al.trades set status='selling', sell_cid=$2, sell_attempts=sell_attempts+1, exit_reason=$3 where id=$1`, [t.id, cid, reason]);
  try {
    const o = await broker.submit({ symbol: t.symbol, qty: t.qty, side: 'sell', clientId: cid });
    await db.q(`update al.trades set sell_order_id=$2 where id=$1`, [t.id, o.id]);
    log.push(`Sell ${t.qty} ${t.symbol}: ${reason}`);
  } catch (e: any) { log.push(`Sell of ${t.symbol} not accepted: ${e.message}`); }
}

export async function exits(ctx: Ctx, m: Market, rules: Rules) {
  const { db, broker } = ctx;
  const wanted = await getSetting<{ symbol: string; reason: string; at: string }[]>(db, 'sell_now', []);
  const asked = (t: any) => wanted.find((w) => (w.symbol === '*' || w.symbol === t.symbol) && new Date(t.created_at) <= new Date(w.at));
  const acct = await broker.account();
  const pos = Object.fromEntries((await broker.positions()).map((p) => [p.symbol, p]));
  const held: any[] = [];
  for (const t of await db.q(`select * from al.trades where status='open' order by id`)) {
    const p = pos[t.symbol];
    if (!p) { ctx.log.push(`${t.symbol} is in our records but not at the broker`); continue; }
    const why = asked(t)?.reason ?? exitReason({
      buyPrice: t.buy_price, price: p.price, buyDate: etDate(new Date(t.buy_at)), holdDays: t.hold_days,
      today: m.today, minutesToClose: m.minutesToClose, tradingDays: m.days, rules,
    });
    if (why) { await sell(ctx, t, why); continue; }
    held.push({ ...t, price: p.price, value: p.price * t.qty, move: p.price / t.buy_price - 1 });
  }
  if (wanted.length) {
    // Keep an instruction until the broker confirms every sale it covers.
    const left = await db.q(`select symbol, created_at from al.trades where status in ('buying','open','selling')`);
    await setSetting(db, 'sell_now', wanted.filter((w) => left.some((t) => asked(t) === w)));
  }

  // Trim anything over the single-stock cap, whether from a price rise or a tighter rule.
  for (const t of held) {
    const cap = (acct.equity * rules.maxPositionPct) / 100;
    if (t.value <= cap * 0.985) continue;
    const extra = Math.ceil((t.value - cap * 0.9) / t.price);
    if (extra >= t.qty) { await sell(ctx, t, `Over the ${rules.maxPositionPct}% limit for one stock`); t.gone = true; continue; }
    if (extra < 1) continue;
    const child = await split(db, t.id, extra);
    const [row] = await db.q(`select * from al.trades where id=$1`, [child]);
    await sell(ctx, row, `Part sold to stay under the ${rules.maxPositionPct}% limit for one stock`);
    t.value -= extra * t.price;
  }

  // Meet a tighter cash or number-of-stocks rule by selling the weakest first.
  const busy = await db.q(`select 1 from al.trades where status='selling' limit 1`);
  if (busy.length) return;
  const left = held.filter((t) => !t.gone).sort((a, b) => a.move - b.move);
  let short = acct.cash < (acct.equity * Math.max(0, rules.minCashPct - 2)) / 100 ? (acct.equity * rules.minCashPct) / 100 - acct.cash : 0;
  let over = left.length - rules.maxOpenPositions;
  for (const t of left) {
    if (short <= 0 && over <= 0) break;
    await sell(ctx, t, short > 0 ? `Sold to keep at least ${rules.minCashPct}% in cash` : `Sold to hold no more than ${rules.maxOpenPositions} stocks`);
    short -= t.value; over -= 1;
  }
}

const MIN_PRICE = 5;
/** On the IEX exchange alone, which is a few percent of all US trading. */
const MIN_IEX_DOLLARS = 300_000;
const BATCH = 40, BATCHES_PER_RUN = 3;

export async function aiSpentToday(db: Db, now: Date) {
  return (await db.q(`select coalesce(sum(usd),0)::float8 as usd from al.costs where day=$1`, [etDate(now)]))[0].usd as number;
}
export const aiCap = () => Number(process.env.MAX_AI_USD_PER_DAY || 5);

/** Why no buying is possible right now, or null if it is. */
export function buyingClosed(m: Market, rules: Rules): string | null {
  if (rules.buyingPaused) return 'Karthik has paused buying';
  if (m.today < PILOT_START || m.today > rules.pilotEnd) return 'Outside the pilot dates';
  const lastDay = m.days.filter((d) => d <= rules.pilotEnd).at(-1) === m.today;
  if (lastDay && m.minutesToClose < 120) return 'Too late on the last day to open a new trade';
  if (m.minutesToClose < 50) return 'Too close to the end of the day to open a new trade';
  return null;
}

export async function readAndBuy(ctx: Ctx, m: Market, rules: Rules) {
  const { db, broker, now, log } = ctx;
  // News from before the previous close is stale.
  await db.q(`update al.articles set judged_at=now() where judged_at is null and published_at < $1::timestamptz`, [m.prevClose.toISOString()]);

  for (let b = 0; b < BATCHES_PER_RUN; b++) {
    const spent = await aiSpentToday(db, now);
    if (spent >= aiCap()) { log.push(`Stopped reading news: today's AI budget of $${aiCap()} is used`); return; }

    const pool = await db.q(
      `select a.*, s.name as source_name, s.trust from al.articles a join al.sources s on s.key=a.source_key
       where a.judged_at is null order by a.published_at desc limit 150`);
    if (!pool.length) return;
    const symbolsFor = (a: any): string[] => (a.source_key === 'fed' ? MACRO_FUNDS : a.symbols.length <= 4 ? a.symbols : []);
    const quotes = await broker.quotes([...new Set(pool.flatMap(symbolsFor))]);
    const usable = (s: string) => { const q: Quote | undefined = quotes[s]; return !!q && q.price >= MIN_PRICE && q.dollarVolume >= MIN_IEX_DOLLARS; };
    const good = pool.filter((a) => !rules.blockedSources.includes(a.source_key) && symbolsFor(a).some(usable));
    const batch = good.slice(0, BATCH);
    const batchIds = new Set(batch.map((a) => a.id)), goodIds = new Set(good.map((a) => a.id));
    const drop = pool.filter((a) => !goodIds.has(a.id)).map((a) => a.id);
    if (drop.length) await db.q(`update al.articles set judged_at=now() where id in (select x::int from jsonb_array_elements_text($1::text::jsonb) x)`, [JSON.stringify(drop)]);
    if (!batch.length) continue;

    const ids = JSON.stringify([...batchIds]);
    // Counted first, so an article that breaks the AI call is tried twice and then dropped.
    await db.q(`update al.articles set attempts=attempts+1, judged_at=case when attempts>=1 then now() end
                where id in (select x::int from jsonb_array_elements_text($1::text::jsonb) x)`, [ids]);
    const pos = Object.fromEntries((await broker.positions()).map((p) => [p.symbol, p]));
    const open = await db.q(`select * from al.trades where status in ('open','buying','selling')`);
    const past = await db.q(`select t.*, s.name as source_name from al.trades t join al.sources s on s.key=t.source_key
                             where t.status='closed' and t.parent_id is null order by t.sell_at desc limit 15`);
    const answer = await ctx.judge(db, {
      now: now.toISOString(), minutesToClose: Math.round(m.minutesToClose), rules,
      articles: batch.map((a) => ({
        id: a.id, source: a.source_name, trust: Number(a.trust.toFixed(2)), published: new Date(a.published_at).toISOString(),
        headline: a.headline, summary: a.summary,
        prices: Object.fromEntries(symbolsFor(a).filter(usable).map((s) => [s, { price: quotes[s].price, changeTodayPct: Number(quotes[s].changePct.toFixed(2)) }])),
      })),
      holdings: open.filter((t) => t.status === 'open' && pos[t.symbol]).map((t) => ({
        symbol: t.symbol, boughtBecause: t.reason, changePct: Number(((pos[t.symbol].price / t.buy_price - 1) * 100).toFixed(2)),
      })),
      lessons: past.map((t) => ({
        symbol: t.symbol, source: t.source_name, headline: t.headline, reason: t.reason,
        resultPct: Number(((t.sell_price / t.buy_price - 1) * 100).toFixed(2)), exit: t.exit_reason,
      })),
    }).catch(async (e) => {
      // A rate limit or outage is not the articles' fault: leave them for the next run.
      if (e?.status === 429 || e?.status >= 500)
        await db.q(`update al.articles set attempts=attempts-1, judged_at=null where id in (select x::int from jsonb_array_elements_text($1::text::jsonb) x)`, [ids]);
      throw e;
    });
    await db.q(`update al.articles set judged_at=now() where id in (select x::int from jsonb_array_elements_text($1::text::jsonb) x)`, [ids]);

    const ranked = answer.decisions
      .map((d) => ({ ...d, symbol: d.symbol.toUpperCase(), confidence: Math.min(100, Math.max(0, d.confidence)), a: batch.find((a) => a.id === d.article_id) }))
      .filter((d) => d.a)
      .map((d) => ({ ...d, score: scoreOf(d.confidence, d.a.trust) }))
      .sort((x, y) => y.score - x.score);
    let buys = 0;
    for (const d of ranked) {
      let outcome = 'Turned down';
      if (d.action === 'SELL') {
        const t = (await db.q(`select * from al.trades where status='open' and symbol=$1 order by id limit 1`, [d.symbol]))[0];
        if (t) { await sell(ctx, t, `${d.reason} News: ${d.a.headline} (${d.a.url})`); outcome = 'Sold'; } else outcome = 'Not held';
      } else if (d.action === 'BUY') {
        outcome = symbolsFor(d.a).includes(d.symbol) && usable(d.symbol)
          ? await tryBuy(ctx, m, rules, d, quotes[d.symbol].price) : 'Not bought: the stock is not the one in the news, or trades too thinly';
        if (outcome === 'Bought') buys++;
      }
      await db.q(`insert into al.decisions (article_id, symbol, action, outcome, reason, confidence, score) values ($1,$2,$3,$4,$5,$6,$7)`,
        [d.a.id, d.symbol, d.action, outcome, d.reason, d.confidence, d.score]);
    }
    await db.q(`insert into al.scans (read_count, buys, summary) values ($1,$2,$3)`, [batch.length, buys, answer.summary]);
    log.push(`Read ${batch.length} articles, bought ${buys}`);
    if (good.length <= BATCH) return;
  }
}

/** Every hard limit is checked here, after the AI has spoken. */
export async function tryBuy(ctx: Ctx, m: Market, rules: Rules, d: { symbol: string; confidence: number; score: number; hold_days: number; reason: string; a: any }, price: number): Promise<string> {
  const { db, broker, log, now } = ctx;
  const no = (why: string) => `Not bought: ${why}`;
  const shut = buyingClosed(m, rules);
  if (shut) return no(shut);
  if (!d.reason.trim()) return no('no written reason');
  if (rules.blockedSymbols.includes(d.symbol)) return no('Karthik has ruled this stock out');
  if (d.score < rules.minScore) return no(`score ${d.score.toFixed(0)} is below ${rules.minScore}, after allowing for trust in the source`);
  // An order that has just filled has already left cash, so it must stop counting as reserved.
  await sync(ctx);
  const live = await db.q(`select * from al.trades where status in ('open','buying','selling')`);
  const positions = await broker.positions();
  if (live.some((t) => t.symbol === d.symbol) || positions.some((p) => p.symbol === d.symbol)) return no('already held');
  if (new Set([...live.map((t) => t.symbol), ...positions.map((p) => p.symbol)]).size >= rules.maxOpenPositions) return no(`already holding ${rules.maxOpenPositions} stocks`);
  const since = new Date(now.getTime() - 20 * 3600_000).toISOString();
  const recent = await db.q(`select symbol, created_at, article_id from al.trades where status<>'failed' and parent_id is null and created_at > $1::timestamptz`, [since]);
  if (recent.filter((t) => etDate(new Date(t.created_at)) === m.today).length >= rules.maxNewTradesPerDay) return no(`already opened ${rules.maxNewTradesPerDay} trades today`);
  if ((await db.q(`select 1 from al.trades where article_id=$1 and symbol=$2 and status<>'failed' limit 1`, [d.a.id, d.symbol])).length) return no('already traded on this news');
  if (!(await broker.tradable(d.symbol))) return no('the broker does not offer this stock');
  const acct = await broker.account();
  if (acct.blocked) return no('the broker has blocked the account');
  const reserved = live.filter((t) => t.status === 'buying').reduce((s, t) => s + t.qty * t.est_price, 0);
  const qty = sizeBuy({ equity: acct.equity, cash: acct.cash, reserved, price, score: d.score, rules });
  if (qty < 1) return no('the cash and size limits leave no room');

  const cid = `anch-b-${crypto.randomUUID()}`;
  const [row] = await db.q(
    `insert into al.trades (symbol, qty, status, article_id, source_key, headline, url, reason, confidence, score, hold_days, created_at, buy_cid, est_price)
     values ($1,$2,'buying',$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,$12,$13) returning id`,
    [d.symbol, qty, d.a.id, d.a.source_key, d.a.headline, d.a.url, d.reason, d.confidence, d.score, Math.min(3, Math.max(1, Math.round(d.hold_days))), now.toISOString(), cid, price]);
  try {
    const o = await broker.submit({ symbol: d.symbol, qty, side: 'buy', clientId: cid });
    await db.q(`update al.trades set buy_order_id=$2 where id=$1`, [row.id, o.id]);
    log.push(`Buy ${qty} ${d.symbol}: ${d.a.headline}`);
    return 'Bought';
  } catch (e: any) {
    // Leave the row as "buying": the next sync asks the broker whether the order exists.
    log.push(`Buy of ${d.symbol} not confirmed: ${e.message}`);
    return no('the broker did not confirm the order');
  }
}

export async function snapshot({ db, broker }: Ctx, marketOpen: boolean) {
  const [last] = await db.q(`select at from al.snapshots order by at desc limit 1`);
  if (last && Date.now() - new Date(last.at).getTime() < (marketOpen ? 4 : 180) * MIN) return;
  const a = await broker.account();
  await db.q(`insert into al.snapshots (equity, cash, invested) values ($1,$2,$3)`, [a.equity, a.cash, a.equity - a.cash]);
}
