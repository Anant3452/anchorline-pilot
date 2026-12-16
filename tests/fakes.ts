import { PGlite } from '@electric-sql/pglite';
import { migrate, setSetting, type Db } from '@/lib/db';
import type { Broker, Order, Position } from '@/lib/alpaca';
import type { Incoming, Mailer } from '@/lib/mail';
import type { Judgement } from '@/lib/ai';

export async function freshDb(): Promise<Db> {
  const pg = new PGlite();
  const db: Db = { q: async (t, p = []) => (await pg.query(t, p as any[])).rows as any };
  await migrate(db);
  await setSetting(db, 'trading_on', true);
  return db;
}

export const DAYS = ['2026-12-10', '2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21'];

export class FakeBroker implements Broker {
  cash = 100_000; pos: Record<string, number> = {}; orders: Record<string, Order & { side: string; symbol: string; qty: number }> = {};
  open = true; clock = new Date('2026-12-16T15:00:00Z'); fill = true; failSubmit = false;
  constructor(public px: Record<string, number>) {}
  async account() { return { equity: this.cash + Object.entries(this.pos).reduce((s, [k, q]) => s + q * this.px[k], 0), cash: this.cash, blocked: false }; }
  async positions(): Promise<Position[]> { return Object.entries(this.pos).filter(([, q]) => q > 0).map(([symbol, qty]) => ({ symbol, qty, price: this.px[symbol], value: qty * this.px[symbol] })); }
  async isOpen() { return this.open; }
  async calendar() { return DAYS.map((date) => ({ date, open: '09:30', close: '16:00' })); }
  async submit(o: any): Promise<Order> {
    if (this.failSubmit) throw new Error('refused');
    const r = { id: 'o' + Object.keys(this.orders).length, status: 'new', filledQty: 0, filledPrice: null, filledAt: null, side: o.side, symbol: o.symbol, qty: o.qty } as any;
    this.orders[o.clientId] = r;
    if (this.fill) this.fillOrder(r, o.qty, 'filled');
    return r;
  }
  fillOrder(r: any, qty: number, status: string) {
    const d = r.side === 'buy' ? 1 : -1;
    this.cash -= d * qty * this.px[r.symbol]; this.pos[r.symbol] = (this.pos[r.symbol] ?? 0) + d * qty;
    Object.assign(r, { status, filledQty: qty, filledPrice: this.px[r.symbol], filledAt: this.clock.toISOString() });
  }
  async orderByClientId(id: string) { return this.orders[id] ?? null; }
  async tradable() { return true; }
  async quotes(s: string[]) { return Object.fromEntries(s.filter((x) => this.px[x]).map((x) => [x, { price: this.px[x], changePct: 1, dollarVolume: 5e6 }])); }
  async news() { return []; }
}

export class FakeMailer implements Mailer {
  inbox: Incoming[] = []; sent: { subject: string; text: string }[] = [];
  async fetchNew(known: any) { const k = await known(this.inbox.map((m) => m.messageId)); return this.inbox.filter((m) => !k.has(m.messageId)); }
  async send(m: any) { this.sent.push(m); }
}

export async function addArticle(db: Db, symbol: string, source = 'benzinga', at = '2026-12-16T14:00:00Z'): Promise<number> {
  return (await db.q(`insert into al.articles (source_key,url,headline,symbols,published_at) values ($1,$2,$3,$4::text::jsonb,$5::timestamptz) returning id`,
    [source, `https://example.com/${symbol}/${at}`, `${symbol} raises its forecast`, JSON.stringify([symbol]), at]))[0].id;
}

export const buyAll = (confidence = 90, hold = 2) => async (_: Db, i: any): Promise<Judgement> => ({
  decisions: i.articles.map((a: any) => ({ article_id: a.id, symbol: Object.keys(a.prices)[0], action: 'BUY' as const, confidence, hold_days: hold, reason: 'It raised its forecast by 20%.' })),
  summary: 'Company forecasts were raised.',
});
export const noChange = {
  maxPositionPct: null, maxHoldDays: null, minCashPct: null, maxOpenPositions: null, maxNewTradesPerDay: null, stopLossPct: null, takeProfitPct: null, minScore: null,
  buyingPaused: null, blockSymbols: [], unblockSymbols: [], blockThemes: [], unblockThemes: [], onlyThemes: null, blockSources: [], unblockSources: [], pilotEnd: null, addNote: null, sellNow: [],
};
