import { ValueChart } from './charts';
import { Down, Headline, Stats, TradeCard } from './parts';
import { fullPicture, safe, summary, trades } from '@/lib/view';
import { usd } from '@/lib/report';
import { ist, longDate } from '@/lib/time';
import { RULE_LABELS, START_EQUITY, TARGET_TRADES } from '@/lib/rules';

export const dynamic = 'force-dynamic';
const show = (v: unknown) => (Array.isArray(v) ? v.join('; ') || 'None' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v));

export default async function Karthik() {
  const d = await safe(async () => ({ s: await summary(), ts: await trades(), f: await fullPicture() }));
  if (!d) return <Down />;
  const { s, ts, f } = d;
  const total = f.costs.reduce((a, c) => a + c.usd, 0);
  const lastRun = f.runs[0];
  return (
    <>
      <Headline title="The full picture" value={s.equity} gain={s.gain} start={START_EQUITY} s={s} />
      {!f.on && <p className="note">Trading is switched off. The system is not reading news, trading or sending email.</p>}
      <Stats items={[
        ['Completed trades', `${s.completed} of ${TARGET_TRADES}`], ['Made a profit', s.completed ? `${s.wins} of ${s.completed}` : 'None yet'],
        ['Stocks held', s.held], ['Cash', usd(s.cash, 0)], ['Running cost so far', usd(total)],
      ]} />
      <section className="card"><h2>Portfolio value</h2><ValueChart points={s.points} start={START_EQUITY} label="Portfolio value" /></section>
      <section className="card"><h2>Every trade and its reason</h2>
        <div>{ts.length ? ts.map((t) => <TradeCard key={t.id} t={t} full />) : <p className="empty">No trades yet. Each one will appear here with its reason and a link to the news.</p>}</div>
      </section>
      <section className="card"><h2>Looked at and turned down</h2>
        {f.passed.length ? <div className="scroll"><table><thead><tr><th>Stock</th><th>News</th><th>Why not</th></tr></thead><tbody>
          {f.passed.map((p, i) => <tr key={i}><td><b>{p.symbol}</b><br /><span className="small soft">{ist(p.at)}</span></td><td><a href={p.url} target="_blank" rel="noreferrer">{p.headline}</a></td><td>{p.outcome === 'Turned down' ? p.reason : p.outcome}</td></tr>)}
        </tbody></table></div> : <p className="empty">Nothing yet.</p>}
      </section>
      <div className="two">
        <section className="card"><h2>Cost of running the system</h2>
          {f.costs.length ? <table><thead><tr><th>US trading day</th><th className="n">AI requests</th><th className="n">Cost</th></tr></thead><tbody>
            {f.costs.map((c) => <tr key={c.day}><td>{longDate(c.day)}</td><td className="n">{c.calls}</td><td className="n">{usd(c.usd)}</td></tr>)}
          </tbody></table> : <p className="empty">No cost yet.</p>}
          {f.purposes.length > 0 && <p className="small soft">{f.purposes.map((p) => `${p.purpose}: ${usd(p.usd)}`).join('. ')}. </p>}
          <p className="small soft">AI use is valued at Google's list prices, so the actual bill is lower on its free plan. Hosting, database, email and broker are on free plans.</p>
        </section>
        <section className="card"><h2>How far each source is trusted</h2>
          <div className="scroll"><table><thead><tr><th>Source</th><th className="n">Trust</th><th className="n">At start</th><th className="n">Right / wrong</th><th className="n">Articles</th></tr></thead><tbody>
            {f.sources.map((x) => <tr key={x.key}><td>{x.name}</td><td className="n">{(x.trust * 100).toFixed(0)}%</td><td className="n">{(x.start_trust * 100).toFixed(0)}%</td><td className="n">{x.wins} / {x.losses}</td><td className="n">{x.articles}</td></tr>)}
          </tbody></table></div>
          <p className="small soft">The twelve most used sources. A source gains trust when a trade based on it makes money and loses trust when it does not. Less trust means a higher bar for buying.</p>
        </section>
        <section className="card"><h2>Conditions in force</h2>
          <table><tbody>{Object.entries(RULE_LABELS).map(([k, label]) => <tr key={k}><td>{label}</td><td className="n" style={{ whiteSpace: 'normal' }}>{show((f.rules as any)[k])}</td></tr>)}</tbody></table>
        </section>
        <section className="card"><h2>Changes and emails</h2>
          {f.changes.map((c, i) => <p key={i}><b>{c.summary}</b><br /><span className="small soft">{c.applied_at ? `In force since ${ist(c.applied_at)}` : `Starts ${c.effective_date}`}</span></p>)}
          {f.emails.length ? <table><tbody>{f.emails.map((e, i) => <tr key={i}><td><b>{e.subject}</b><br /><span className="small soft">{e.direction === 'in' ? 'Received' : 'Sent'} {ist(e.at)}. {e.outcome}</span></td></tr>)}</tbody></table> : <p className="empty">No emails yet.</p>}
          {f.others > 0 && <p className="small soft">{f.others} from other senders, not opened or followed.</p>}
        </section>
      </div>
      <details className="card"><summary>System activity{lastRun ? `: last ran ${ist(lastRun.at)}${lastRun.ok ? '' : ', with a problem'}` : ': has not run yet'}</summary>
        {f.scans.map((x, i) => <p key={i}><b>{ist(x.at)}</b>: read {x.read_count} articles, bought {x.buys}. {x.summary}</p>)}
        {f.runs.map((r, i) => <p key={i} className="small soft">{ist(r.at)}: {r.steps.join('. ') || 'Nothing to do'}</p>)}
      </details>
    </>
  );
}
