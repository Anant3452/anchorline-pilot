import { XMLParser } from 'fast-xml-parser';
import { getSetting, setSetting, type Db } from './db';
import type { Broker } from './alpaca';

export interface RawArticle { source: string; url: string; headline: string; summary: string; symbols: string[]; publishedAt: string }

/** Broad funds the system may use for economy-wide news, which names no company. */
export const MACRO_FUNDS = ['SPY', 'QQQ', 'IWM', 'XLF', 'KRE', 'XLE', 'TLT', 'GLD'];

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', cdataPropName: undefined, processEntities: true });
const list = (x: any): any[] => (x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]);
const str = (x: any): string => (typeof x === 'object' && x !== null ? String(x['#text'] ?? '') : String(x ?? ''));

export const clean = (html: string) =>
  html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#8217;|&rsquo;|&#39;/g, "'").replace(/&#\d+;|&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim();

const RELEASES = /^(businesswire|globenewswire|prnewswire|accessnewswire|newsfilecorp)\.com$/;
/** Alpaca's feed carries many publishers. Each is its own source, so each earns its own trust. */
export function publisher(url: string): { key: string; name: string; trust: number } {
  const host = new URL(url).hostname.toLowerCase().replace(/^(www|news|newsroom|ir|investors?)\./, '');
  const key = host === 'benzinga.com' ? 'benzinga' : host === 'prnewswire.com' ? 'prnewswire' : host;
  return { key, name: RELEASES.test(host) ? `${host} (company releases)` : host, trust: RELEASES.test(host) ? 0.75 : 0.7 };
}

/** A link must lead to the story itself, so that someone can check it. */
export function isStoryLink(url: string): boolean {
  try {
    const u = new URL(url), path = u.pathname.replace(/\/+$/, '');
    return /^https?:$/.test(u.protocol) && !/\/(industry|category|categories|topics?|tags?|sectors?)(\/|$)/i.test(path) && path.length > 12;
  } catch { return false; }
}

/** Company releases name their ticker like "(NYSE: ABC)". */
export function tickersIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b(?:NYSE(?:\s+American|\s+Arca)?|NASDAQ(?:\s?-?\s?[A-Z]{2})?|Nasdaq)\s*:\s*([A-Z]{1,5}(?:\.[A-Z])?)\b/gi)) out.add(m[1].toUpperCase());
  return [...out];
}

export function parseRss(body: string, source: string): RawArticle[] {
  return list(xml.parse(body)?.rss?.channel?.item).map((i) => {
    const headline = clean(str(i.title)), summary = clean(str(i.description)).slice(0, 1500);
    return {
      source, url: str(i.link).trim(), headline, summary,
      symbols: source === 'fed' ? [] : tickersIn(`${headline} ${summary}`),
      publishedAt: new Date(str(i.pubDate)).toISOString(),
    };
  });
}

export function parseSecFeed(body: string, cikToTicker: Record<string, string>): RawArticle[] {
  const out: RawArticle[] = [];
  for (const e of list(xml.parse(body)?.feed?.entry)) {
    const title = str(e.title);
    const m = title.match(/^8-K(?:\/A)?\s+-\s+(.+?)\s+\((\d+)\)/);
    const ticker = m && cikToTicker[String(Number(m[2]))];
    const url = list(e.link)[0]?.['@href'];
    if (!m || !ticker || !url) continue;
    const items = [...clean(str(e.summary)).matchAll(/Item \d+\.\d+:?\s.*?(?=Item \d|$)/g)].map((x) => x[0].trim());
    out.push({
      source: 'sec', url, headline: `${m[1]} filed an 8-K: ${items.join('; ') || 'current report'}`.slice(0, 400),
      summary: '', symbols: [ticker], publishedAt: new Date(str(e.updated)).toISOString(),
    });
  }
  return out;
}

/** The press-release exhibit says more than the form itself, so prefer it. */
export function mainDocument(indexHtml: string): string | null {
  const rows = [...indexHtml.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((r) => r[0]);
  const find = (type: RegExp) => {
    for (const r of rows) {
      const href = r.match(/href="([^"]+\.html?)"/i)?.[1];
      if (href && type.test(clean(r))) return href.replace(/^\/ix\?doc=/, '');
    }
    return null;
  };
  return find(/\bEX-99(\.\d+)?\b/i) ?? find(/\b8-K(\/A)?\b/);
}

async function get(url: string, agent: string): Promise<string> {
  const r = await fetch(url, { headers: { 'user-agent': agent }, signal: AbortSignal.timeout(12_000), cache: 'no-store' });
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
  return r.text();
}
const AGENT = 'anchorline-pilot/1.0';

async function sec(db: Db): Promise<RawArticle[]> {
  // The SEC turns away automated readers that do not give a contact address.
  const contact = process.env.SEC_CONTACT_EMAIL;
  if (!contact) throw new Error('skipped: SEC_CONTACT_EMAIL is not set');
  const agent = `Anchorline Pilot ${contact}`;
  let saved = await getSetting<{ at: number; map: Record<string, string> }>(db, 'cik_map', { at: 0, map: {} });
  if (Date.now() - saved.at > 7 * 86400_000) {
    const map: Record<string, string> = {};
    for (const c of Object.values<any>(JSON.parse(await get('https://www.sec.gov/files/company_tickers.json', agent))))
      if (/^[A-Z]{1,5}$/.test(c.ticker)) map[c.cik_str] ??= c.ticker;
    saved = { at: Date.now(), map };
    await setSetting(db, 'cik_map', saved);
  }
  const feed = await get('https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&output=atom&count=100', agent);
  const found = parseSecFeed(feed, saved.map);
  const known = new Set((await db.q(`select url from al.articles where source_key='sec' and seen_at > now() - interval '7 days'`)).map((r) => r.url));
  const fresh = found.filter((a) => !known.has(a.url)).slice(0, 15);
  for (const a of fresh) {
    try {
      const doc = mainDocument(await get(a.url, agent));
      if (doc) a.summary = clean(await get(new URL(doc, a.url).href, agent)).slice(0, 2500);
    } catch { /* the headline still names the filing items */ }
    await new Promise((r) => setTimeout(r, 250)); // stay well under the SEC's request limit
  }
  return fresh;
}

/** The feed cuts releases short, before the ticker, so the new ones are opened. */
async function prnewswire(db: Db): Promise<RawArticle[]> {
  const found = parseRss(await get('https://www.prnewswire.com/rss/news-releases-list.rss', AGENT), 'prnewswire');
  const known = new Set((await db.q(`select url from al.articles where source_key='prnewswire' and seen_at > now() - interval '3 days'`)).map((r) => r.url));
  const fresh = found.filter((a) => !known.has(a.url)).slice(0, 12);
  await Promise.all(fresh.map(async (a) => {
    try {
      const page = clean((await get(a.url, AGENT)).match(/<section class="release-body[\s\S]*?<\/section>/)?.[0] ?? '');
      if (page) { a.symbols = tickersIn(page.slice(0, 6000)); a.summary = page.slice(0, 2000); }
    } catch { /* kept without a ticker, so it is not opened again */ }
  }));
  return fresh;
}

/** Reads every source. One source failing never stops the others. */
export async function collect(db: Db, broker: Broker, since: Date, blocked: string[]): Promise<{ added: number; problems: string[] }> {
  const jobs: Record<string, () => Promise<RawArticle[]>> = {
    feed: async () => (await broker.news(since.toISOString())).filter((n) => isStoryLink(n.url)).map((n) => ({
      source: publisher(n.url).key, url: n.url, headline: clean(n.headline), summary: clean(n.summary).slice(0, 1500), symbols: n.symbols, publishedAt: n.publishedAt,
    })),
    sec: () => sec(db),
    fed: async () => parseRss(await get('https://www.federalreserve.gov/feeds/press_all.xml', AGENT), 'fed'),
    prnewswire: () => prnewswire(db),
  };
  const keys = Object.keys(jobs).filter((k) => !blocked.includes(k));
  const results = await Promise.allSettled(keys.map((k) => jobs[k]()));
  let added = 0;
  const problems: string[] = [];
  for (const [i, r] of results.entries()) {
    if (r.status === 'rejected') { problems.push(`${keys[i]}: ${r.reason?.message ?? r.reason}`); continue; }
    const rows = r.value.filter((a) => isStoryLink(a.url) && !blocked.includes(a.source) && new Date(a.publishedAt) >= since);
    if (!rows.length) continue;
    const pubs = [...new Map(rows.filter((a) => !['sec', 'fed'].includes(a.source)).map((a) => [a.source, publisher(a.url)])).values()];
    await db.q(
      `insert into al.sources (key, name, trust, start_trust) select x->>'key', x->>'name', (x->>'trust')::float8, (x->>'trust')::float8
       from jsonb_array_elements($1::text::jsonb) x on conflict (key) do nothing`, [JSON.stringify(pubs)]);
    const ins = await db.q(
      `insert into al.articles (source_key, url, headline, summary, symbols, published_at)
       select x->>'source', x->>'url', x->>'headline', x->>'summary', x->'symbols', (x->>'publishedAt')::timestamptz
       from jsonb_array_elements($1::text::jsonb) x on conflict (url) do nothing returning id`,
      [JSON.stringify(rows)],
    );
    added += ins.length;
  }
  return { added, problems };
}
