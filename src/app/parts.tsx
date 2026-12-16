import type { Summary, Trade } from '@/lib/view';
import { pct, signed, usd } from '@/lib/report';
import { ist } from '@/lib/time';

export const tone = (n: number) => (n > 0 ? 'good' : n < 0 ? 'bad' : '');

export const Down = () => (
  <><h1>Anchorline news pilot</h1><p className="note">The records cannot be read at the moment. Please reload this page in a minute.</p></>
);

export function Stats({ items }: { items: [string, React.ReactNode][] }) {
  return <dl className="stats">{items.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

export function Headline({ title, value, gain, start, s }: { title: string; value: number; gain: number; start: number; s: Summary }) {
  return (
    <div className="head">
      <h1>{title}</h1>
      <p className="big">{usd(value)}</p>
      <p><span className={`num ${tone(gain)}`}>{signed(gain)} ({pct((gain / start) * 100)})</span> since the pilot began with {usd(start)}</p>
      <p className="soft small">{s.at ? `Last updated ${ist(s.at)}` : 'The pilot has not started recording yet.'}</p>
    </div>
  );
}

const STATE: Record<string, string> = { buying: 'Buying', open: 'Held', selling: 'Selling', closed: 'Sold' };

export function TradeCard({ t, full }: { t: Trade; full?: boolean }) {
  return (
    <article className="trade">
      <header>
        <b>{t.symbol}</b><span className="tag">{t.parent_id ? 'Part sold' : STATE[t.status]}</span>
        <span className="soft small">{t.buy_at ? `Bought ${ist(t.buy_at)}` : `Ordered ${ist(t.created_at)}`}{t.sell_at ? `, sold ${ist(t.sell_at)}` : ''}</span>
        {t.pnl !== null && t.sell_price !== null && t.buy_price !== null && <span className={`num ${tone(t.pnl)}`}>{signed(t.pnl)} ({pct((t.sell_price / t.buy_price - 1) * 100)})</span>}
      </header>
      <p>{t.reason}</p>
      <p className="small">News: <a href={t.url} target="_blank" rel="noreferrer">{t.headline}</a> <span className="soft">({t.source_name})</span></p>
      {t.exit_reason && <p className="small">Why sold: {t.exit_reason}</p>}
      {full && <p className="small soft num">{t.qty} shares{t.buy_price ? ` at ${usd(t.buy_price)}` : ''}{t.sell_price ? `, sold at ${usd(t.sell_price)}` : ''}. Confidence {t.confidence.toFixed(0)}, score {t.score.toFixed(0)} after source trust.</p>}
    </article>
  );
}
