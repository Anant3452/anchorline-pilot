import postgres from 'postgres';

/** Minimal query interface, so tests can run the real SQL on an in-memory Postgres. */
export interface Db {
  q<T = any>(text: string, params?: unknown[]): Promise<T[]>;
}

let cached: Db | null = null;
const MAX = 4;

export function getDb(): Db {
  if (cached) return cached;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  // prepare:false is required by Supabase's transaction pooler.
  const sql = postgres(url, { prepare: false, max: MAX, idle_timeout: 20, connect_timeout: 10, ssl: /@(localhost|127\.0\.0\.1)[:\/]/.test(url) ? false : 'require' });
  // Supabase's pooler stalls when queries are queued up on one connection, so never send more than one per connection.
  let free = MAX;
  const waiting: (() => void)[] = [];
  cached = {
    q: async (text, params = []) => {
      if (free > 0) free--; else await new Promise<void>((go) => waiting.push(go));
      try { return [...(await sql.unsafe(text, params as any[]))] as any; }
      finally { const next = waiting.shift(); if (next) next(); else free++; }
    },
  };
  return cached;
}

/** Private schema: Supabase's public data API does not expose it. */
export const SCHEMA: string[] = [
  `create schema if not exists al`,
  `create table if not exists al.settings (key text primary key, value jsonb not null, updated_at timestamptz not null default now())`,
  `create table if not exists al.sources (
     key text primary key, name text not null, trust double precision not null, start_trust double precision not null,
     wins int not null default 0, losses int not null default 0, updated_at timestamptz not null default now())`,
  `create table if not exists al.articles (
     id serial primary key, source_key text not null references al.sources(key), url text not null unique,
     headline text not null, summary text not null default '', symbols jsonb not null default '[]',
     published_at timestamptz not null, seen_at timestamptz not null default now(),
     judged_at timestamptz, attempts int not null default 0)`,
  `create index if not exists articles_unjudged on al.articles (published_at) where judged_at is null`,
  `create table if not exists al.trades (
     id serial primary key, symbol text not null, qty double precision not null, status text not null,
     article_id int references al.articles(id), source_key text not null, headline text not null, url text not null,
     reason text not null, confidence double precision not null, score double precision not null, hold_days int not null,
     created_at timestamptz not null default now(),
     buy_cid text not null, buy_order_id text, buy_price double precision, buy_at timestamptz, est_price double precision not null,
     sell_cid text, sell_order_id text, sell_attempts int not null default 0, sell_price double precision, sell_at timestamptz,
     exit_reason text, pnl double precision, learned boolean not null default false,
     parent_id int references al.trades(id), note text)`,
  `create table if not exists al.decisions (
     id serial primary key, at timestamptz not null default now(), article_id int references al.articles(id),
     symbol text, action text not null, outcome text not null, reason text not null, confidence double precision, score double precision)`,
  `create table if not exists al.scans (
     id serial primary key, at timestamptz not null default now(), read_count int not null, buys int not null, summary text not null)`,
  `create table if not exists al.trust_log (
     id serial primary key, at timestamptz not null default now(), source_key text not null, trade_id int,
     before double precision not null, after double precision not null, note text not null)`,
  `create table if not exists al.emails (
     id serial primary key, at timestamptz not null default now(), direction text not null, message_id text unique,
     from_addr text, subject text not null, body text not null default '', outcome text not null)`,
  `create table if not exists al.rule_changes (
     id serial primary key, at timestamptz not null default now(), email_id int references al.emails(id),
     summary text not null, change jsonb not null, effective_date text, applied_at timestamptz, before jsonb, after jsonb)`,
  `create table if not exists al.costs (
     id serial primary key, at timestamptz not null default now(), day text not null, purpose text not null, model text not null,
     input_tokens int not null, output_tokens int not null, usd double precision not null)`,
  `create table if not exists al.snapshots (
     id serial primary key, at timestamptz not null default now(), equity double precision not null,
     cash double precision not null, invested double precision not null)`,
  `create table if not exists al.runs (id serial primary key, at timestamptz not null default now(), ok boolean not null, steps jsonb not null)`,
  `create table if not exists al.reports (key text primary key, at timestamptz not null default now(), subject text not null, body text not null)`,
];

export const SOURCES = [
  { key: 'sec', name: 'SEC 8-K filings', trust: 0.85 },
  { key: 'fed', name: 'Federal Reserve', trust: 0.85 },
  { key: 'benzinga', name: 'Benzinga', trust: 0.75 },
  { key: 'prnewswire', name: 'PR Newswire company releases', trust: 0.7 },
];

export async function migrate(db: Db) {
  for (const s of SCHEMA) await db.q(s);
  for (const s of SOURCES)
    await db.q(`insert into al.sources (key, name, trust, start_trust) values ($1,$2,$3,$3) on conflict (key) do update set name=excluded.name`, [s.key, s.name, s.trust]);
}

export async function getSetting<T>(db: Db, key: string, fallback: T): Promise<T> {
  const r = await db.q(`select value from al.settings where key=$1`, [key]);
  return r.length ? (r[0].value as T) : fallback;
}

export async function setSetting(db: Db, key: string, value: unknown) {
  await db.q(
    `insert into al.settings (key, value) values ($1, $2::text::jsonb)
     on conflict (key) do update set value=excluded.value, updated_at=now()`,
    [key, JSON.stringify(value)],
  );
}

/** One run at a time. The lock expires by itself if a run is killed. */
export async function takeLock(db: Db, seconds: number): Promise<boolean> {
  const r = await db.q(
    `insert into al.settings (key, value, updated_at) values ('lock', 'true', now() + make_interval(secs => $1::int))
     on conflict (key) do update set updated_at=excluded.updated_at where al.settings.updated_at < now() returning key`,
    [seconds],
  );
  return r.length > 0;
}
export const freeLock = (db: Db) => db.q(`update al.settings set updated_at = now() - interval '1 second' where key='lock'`);
