import { ValueChart } from '../charts';
import { Down, Headline, Stats, TradeCard } from '../parts';
import { FAMILIES, safe, summary, trades } from '@/lib/view';
import { usd } from '@/lib/report';
import { START_EQUITY } from '@/lib/rules';

export const dynamic = 'force-dynamic';

export default async function Family() {
  const d = await safe(async () => ({ s: await summary(), ts: await trades() }));
  if (!d) return <Down />;
  const { s, ts } = d;
  const share = (n: number) => n / FAMILIES;
  const main = ts.filter((t) => !t.parent_id);
  return (
    <>
      <Headline title="Your family's share" value={share(s.equity)} gain={share(s.gain)} start={share(START_EQUITY)} s={s} />
      <p className="soft">This is an example of what each family sees. The pilot is split equally between the {FAMILIES} families, so one share is one-fourteenth of the portfolio.</p>
      <Stats items={[
        ['Invested in stocks', usd(share(s.equity - s.cash))], ['Held in cash', usd(share(s.cash))],
        ['Companies held', s.held], ['Trades completed', s.completed],
      ]} />
      <section className="card"><h2>How your share has moved</h2>
        <ValueChart points={s.points.map((p) => ({ at: p.at, equity: share(p.equity) }))} start={share(START_EQUITY)} label="Your family's share" /></section>
      <section className="card"><h2>What the pilot holds now</h2>
        <div>{main.filter((t) => t.status !== 'closed').map((t) => <TradeCard key={t.id} t={t} />)}
          {!main.some((t) => t.status !== 'closed') && <p className="empty">Nothing is held at the moment. Your share is in cash.</p>}</div></section>
      <section className="card"><h2>What was sold, and your part of the result</h2>
        <div>{ts.filter((t) => t.status === 'closed').slice(0, 10).map((t) => <TradeCard key={t.id} t={{ ...t, pnl: share(t.pnl ?? 0) }} />)}
          {!ts.some((t) => t.status === 'closed') && <p className="empty">Nothing has been sold yet.</p>}</div></section>
      <section className="card"><h2>How your money is protected</h2>
        <p>This pilot uses practice money. The system never borrows, always keeps some cash, and limits how much goes into any one company, so one bad decision cannot take the portfolio down.</p></section>
    </>
  );
}
