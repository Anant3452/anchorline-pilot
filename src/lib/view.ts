import { getDb, type Db } from './db';
import { loadRules } from './engine';
import { START_EQUITY, type Rules } from './rules';

export const FAMILIES = 14;

export interface Trade {
  id: number; symbol: string; qty: number; status: string; headline: string; url: string; source_name: string; reason: string;
  confidence: number; score: number; buy_price: number | null; buy_at: string | null; sell_price: number | null; sell_at: string | null;
  exit_reason: string | null; pnl: number | null; parent_id: number | null; note: string | null; created_at: string;
}
export interface Point { at: string; equity: number }
export interface Summary { equity: number; cash: number; at: string | null; gain: number; points: Point[]; completed: number; wins: number; held: number }

const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

export async function summary(db: Db = getDb()): Promise<Summary> {
  const [last] = await db.q(`select * from al.snapshots order by at desc limit 1`);
  // At most one point every half hour keeps the chart light.
  const points = await db.q(`select distinct on (floor(extract(epoch from at)/1800)) at, equity from al.snapshots order by floor(extract(epoch from at)/1800), at desc`);
  const [c] = await db.q(`select count(*) filter (where status='closed' and parent_id is null)::int as completed,
    count(*) filter (where status='closed' and parent_id is null and pnl>0)::int as wins,
    count(distinct symbol) filter (where status in ('open','selling'))::int as held from al.trades`);
  const equity = last?.equity ?? START_EQUITY;
  return plain({ equity, cash: last?.cash ?? START_EQUITY, at: last?.at ?? null, gain: equity - START_EQUITY, points, ...c });
}

export const trades = async (db: Db = getDb()): Promise<Trade[]> =>
  plain(await db.q(`select t.*, s.name as source_name from al.trades t join al.sources s on s.key=t.source_key where t.status<>'failed' order by t.created_at desc, t.id desc`));

export async function fullPicture(db: Db = getDb()) {
  const [costs, purposes, sources, emails, changes, passed, runs, scans, on, rules, others] = await Promise.all([
    db.q(`select day, sum(usd)::float8 as usd, count(*)::int as calls from al.costs group by day order by day`),
    db.q(`select purpose, sum(usd)::float8 as usd, count(*)::int as calls from al.costs group by purpose order by 2 desc`),
    db.q(`select s.*, (select count(*)::int from al.articles a where a.source_key=s.key) as articles from al.sources s order by wins + losses desc, articles desc limit 12`),
    db.q(`select at, direction, subject, outcome from al.emails where outcome <> 'Own message' and outcome not like 'From another sender%' order by at desc limit 40`),
    db.q(`select at, summary, effective_date, applied_at from al.rule_changes order by id desc`),
    db.q(`select d.at, d.symbol, d.outcome, d.reason, a.headline, a.url from al.decisions d join al.articles a on a.id=d.article_id
          where d.outcome not in ('Bought','Sold') order by d.at desc limit 25`),
    db.q(`select at, ok, steps from al.runs order by at desc limit 6`),
    db.q(`select at, read_count, buys, summary from al.scans order by at desc limit 6`),
    db.q(`select value from al.settings where key='trading_on'`),
    loadRules(db),
    db.q(`select count(*)::int as n from al.emails where outcome like 'From another sender%'`),
  ]);
  return plain({ costs, purposes, sources, emails, changes, passed, runs, scans, others: others[0].n as number, on: on[0]?.value === true, rules: rules as Rules });
}

/** The page must open even when the database is down. */
export async function safe<T>(f: () => Promise<T>): Promise<T | null> {
  try { return await f(); } catch (e) { console.error(e); return null; }
}
