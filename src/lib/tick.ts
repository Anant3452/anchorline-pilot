import { judge } from './ai';
import { alpaca, type Broker } from './alpaca';
import { freeLock, getDb, getSetting, takeLock, type Db } from './db';
import { exits, learn, loadRules, market, readAndBuy, snapshot, sync, buyingClosed, type Ctx } from './engine';
import { applyDue, gmail, handleMail, type Mailer } from './mail';
import { collect } from './news';
import { sendReportIfDue } from './report';

export interface Deps { db?: Db; broker?: Broker; mailer?: Mailer; judge?: Ctx['judge']; collect?: typeof collect; now?: Date; settleMs?: number }

/** One full pass. It is safe to call at any time: each step decides for itself whether it is due. */
export async function tick(deps: Deps = {}) {
  const db = deps.db ?? getDb(), broker = deps.broker ?? alpaca, mailer = deps.mailer ?? gmail, now = deps.now ?? new Date();
  if (!(await getSetting(db, 'trading_on', false))) return { ok: true, log: ['The pilot is switched off'] };
  if (!(await takeLock(db, 290))) return { ok: true, log: ['Another run is still working'] };
  const log: string[] = [];
  let ok = true;
  const step = async (name: string, f: () => Promise<unknown>) => {
    try { await f(); } catch (e: any) { ok = false; log.push(`${name} failed: ${e?.message ?? e}`); }
  };
  const ctx: Ctx = { db, broker, now, log, judge: deps.judge ?? judge };
  try {
    await step('Email', () => handleMail(db, mailer, now, log));
    await step('Trading', async () => {
      const m = await market(ctx);
      await step('Rule changes', () => applyDue(db, m.today, log));
      await step('Order check', () => sync(ctx));
      await step('Learning', () => learn(ctx));
      await step('Report', () => sendReportIfDue(db, broker, mailer, m, now, log));
      if (m.open) await step('Selling', async () => exits(ctx, m, await loadRules(db)));
      await step('News', async () => {
        const rules = await loadRules(db);
        const { added, problems } = await (deps.collect ?? collect)(db, broker, m.prevClose, rules.blockedSources);
        if (added) log.push(`${added} new articles`);
        log.push(...problems);
        if (!m.open) return;
        const shut = buyingClosed(m, rules);
        if (shut) log.push(shut); else await readAndBuy(ctx, m, rules);
      });
      if (m.open) {
        await new Promise((r) => setTimeout(r, deps.settleMs ?? 2500));
        await step('Order check', () => sync(ctx));
        await step('Learning', () => learn(ctx));
      }
      await step('Snapshot', () => snapshot(ctx, m.open));
    });
  } finally {
    await db.q(`insert into al.runs (ok, steps) values ($1, $2::text::jsonb)`, [ok, JSON.stringify(log)]).catch(() => {});
    await freeLock(db).catch(() => {});
  }
  return { ok, log };
}
