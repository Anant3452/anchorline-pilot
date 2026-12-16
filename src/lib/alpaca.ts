/** Paper account only: the live-trading address appears nowhere in this project. */
const TRADE = 'https://paper-api.alpaca.markets';
const DATA = 'https://data.alpaca.markets';

export interface Account { equity: number; cash: number; blocked: boolean }
export interface Position { symbol: string; qty: number; price: number; value: number }
export interface Order { id: string; status: string; filledQty: number; filledPrice: number | null; filledAt: string | null }
export interface Day { date: string; open: string; close: string }
export interface Quote { price: number; changePct: number; dollarVolume: number }
export interface Headline { url: string; headline: string; summary: string; symbols: string[]; publishedAt: string }

export interface Broker {
  account(): Promise<Account>;
  positions(): Promise<Position[]>;
  isOpen(): Promise<boolean>;
  calendar(from: string, to: string): Promise<Day[]>;
  submit(o: { symbol: string; qty: number; side: 'buy' | 'sell'; clientId: string }): Promise<Order>;
  orderByClientId(id: string): Promise<Order | null>;
  tradable(symbol: string): Promise<boolean>;
  quotes(symbols: string[]): Promise<Record<string, Quote>>;
  news(sinceIso: string): Promise<Headline[]>;
}

class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

async function call(url: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(15_000),
    cache: 'no-store',
    headers: {
      'APCA-API-KEY-ID': process.env.ALPACA_KEY_ID ?? '',
      'APCA-API-SECRET-KEY': process.env.ALPACA_SECRET_KEY ?? '',
      'content-type': 'application/json',
    },
  });
  if (!res.ok) throw new HttpError(res.status, `Alpaca ${res.status} on ${new URL(url).pathname}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

const toOrder = (o: any): Order => ({
  id: o.id, status: o.status, filledQty: Number(o.filled_qty ?? 0),
  filledPrice: o.filled_avg_price ? Number(o.filled_avg_price) : null, filledAt: o.filled_at ?? null,
});

export const alpaca: Broker = {
  async account() {
    const a = await call(`${TRADE}/v2/account`);
    return { equity: Number(a.equity), cash: Number(a.cash), blocked: !!(a.trading_blocked || a.account_blocked) };
  },
  async positions() {
    return (await call(`${TRADE}/v2/positions`)).map((p: any) => ({
      symbol: p.symbol, qty: Number(p.qty), price: Number(p.current_price), value: Number(p.market_value),
    }));
  },
  isOpen: async () => (await call(`${TRADE}/v2/clock`)).is_open,
  calendar: async (from, to) =>
    (await call(`${TRADE}/v2/calendar?start=${from}&end=${to}`)).map((d: any) => ({ date: d.date, open: d.open, close: d.close })),
  submit: async (o) =>
    toOrder(await call(`${TRADE}/v2/orders`, {
      method: 'POST',
      body: JSON.stringify({ symbol: o.symbol, qty: String(o.qty), side: o.side, type: 'market', time_in_force: 'day', client_order_id: o.clientId }),
    })),
  async orderByClientId(id) {
    try { return toOrder(await call(`${TRADE}/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(id)}`)); }
    catch (e) { if (e instanceof HttpError && e.status === 404) return null; throw e; }
  },
  async tradable(symbol) {
    try {
      const a = await call(`${TRADE}/v2/assets/${encodeURIComponent(symbol)}`);
      return a.tradable && a.status === 'active' && a.class === 'us_equity' && a.exchange !== 'OTC';
    } catch (e) { if (e instanceof HttpError && e.status === 404) return false; throw e; }
  },
  async quotes(symbols) {
    const out: Record<string, Quote> = {};
    const good = [...new Set(symbols)].filter((s) => /^[A-Z]{1,5}(\.[A-Z])?$/.test(s));
    for (let i = 0; i < good.length; i += 50) {
      const r = await call(`${DATA}/v2/stocks/snapshots?feed=iex&symbols=${good.slice(i, i + 50).join(',')}`);
      for (const [s, v] of Object.entries<any>(r.snapshots ?? r)) {
        const price = v?.latestTrade?.p, prev = v?.prevDailyBar;
        if (price && prev?.c) out[s] = { price, changePct: (price / prev.c - 1) * 100, dollarVolume: prev.v * (prev.vw ?? prev.c) };
      }
    }
    return out;
  },
  async news(sinceIso) {
    const out: Headline[] = [];
    let token = '';
    for (let page = 0; page < 6; page++) {
      const r = await call(`${DATA}/v1beta1/news?limit=50&sort=desc&start=${encodeURIComponent(sinceIso)}${token ? `&page_token=${encodeURIComponent(token)}` : ''}`);
      for (const n of r.news ?? [])
        if (n.url) out.push({ url: n.url, headline: n.headline, summary: n.summary ?? '', symbols: n.symbols ?? [], publishedAt: n.created_at });
      if (!(token = r.next_page_token ?? '')) break;
    }
    return out;
  },
};
