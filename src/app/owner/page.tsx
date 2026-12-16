import { ValueChart } from '../charts';
import { Down, Headline, Stats } from '../parts';
import { safe, summary, trades, type Trade } from '@/lib/view';
import { pct, signed, usd } from '@/lib/report';
import { START_EQUITY, TARGET_TRADES } from '@/lib/rules';

export const dynamic = 'force-dynamic';

function Result({ title, t }: { title: string; t: Trade }) {
  return <section className="card"><h2>{title}</h2><p><b>{t.symbol}</b>: <span className={`num ${t.pnl! > 0 ? 'good' : 'bad'}`}>{signed(t.pnl!)} ({pct((t.sell_price! / t.buy_price! - 1) * 100)})</span></p><p className="small">Bought on this news: <a href={t.url} target="_blank" rel="noreferrer">{t.headline}</a></p></section>;
}

export default async function Owner() {
  const d = await safe(async () => ({ s: await summary(), ts: await trades() }));
  if (!d) return <Down />;
  const { s, ts } = d;
  const done = ts.filter((t) => t.status === 'closed' && !t.parent_id).sort((a, b) => b.pnl! - a.pnl!);
  const best = done[0], worst = done.at(-1);
  return (
    <>
      <Headline title="How the portfolio is doing" value={s.equity} gain={s.gain} start={START_EQUITY} s={s} />
      <Stats items={[
        ['Trades completed', `${s.completed} of ${TARGET_TRADES}`], ['Made a profit', s.completed ? `${s.wins} of ${s.completed}` : 'None yet'],
        ['In stocks', usd(s.equity - s.cash, 0)], ['In cash', usd(s.cash, 0)],
      ]} />
      <section className="card"><h2>Portfolio value</h2><ValueChart points={s.points} start={START_EQUITY} label="Portfolio value" /></section>
      {best && best.pnl! > 0 || worst && worst.pnl! < 0 ? <div className="two">
        {best && best.pnl! > 0 && <Result title="Best trade" t={best} />}{worst && worst.pnl! < 0 && <Result title="Worst trade" t={worst} />}
      </div> : null}
    </>
  );
}
