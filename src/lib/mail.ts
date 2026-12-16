import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { setSetting, type Db } from './db';
import { readEmail, type EmailReading } from './ai';
import { applyRuleChange, type RuleChange } from './rules';
import { loadRules } from './engine';
import { etDate } from './time';

export interface Incoming { messageId: string; from: string; subject: string; text: string; auth: string; automatic: boolean; date: string }
export interface Mailer {
  fetchNew(known: (ids: string[]) => Promise<Set<string>>): Promise<Incoming[]>;
  send(m: { subject: string; text: string; html?: string; replyTo?: string }): Promise<void>;
}

export const OTHER_SENDER = 'From another sender: only Karthik can change the pilot';
const boss = () => (process.env.KARTHIK_EMAIL ?? '').trim().toLowerCase();

/**
 * The visible sender can be forged. Trust it only if Gmail's own check passed for the same domain.
 * `auth` must be the topmost Authentication-Results header, which Gmail writes itself.
 */
export function senderVerified(from: string, auth: string): boolean {
  if (!/^\s*mx\.google\.com\s*;/i.test(auth)) return false;
  const domain = from.split('@')[1]?.toLowerCase();
  if (!domain) return false;
  const d = domain.replace(/\./g, '\\.');
  return (
    new RegExp(`\\bdmarc=pass\\b[^;]*header\\.from=${d}(?![\\w.-])`, 'i').test(auth) ||
    new RegExp(`\\bdkim=pass\\b[^;]*header\\.(?:i|d)=@?${d}(?![\\w.-])`, 'i').test(auth) ||
    new RegExp(`\\bspf=pass\\b[^;]*smtp\\.mailfrom=(?:[^\\s;@"]+@)?${d}(?![\\w.-])`, 'i').test(auth)
  );
}

/** Keeps only what was newly written, so a reply does not re-apply our own quoted report. */
export function newText(body: string): string {
  const out: string[] = [];
  const lines = body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const two = `${lines[i]} ${lines[i + 1] ?? ''}`;
    if (/^\s*On .{5,200}wrote:\s*$/.test(lines[i]) || (/^\s*On /.test(lines[i]) && /^\s*On .{5,250}wrote:\s*$/.test(two))) break;
    if (/^-{2,}\s*Original Message/i.test(lines[i])) break;
    if (!lines[i].startsWith('>')) out.push(lines[i]);
  }
  return out.join('\n').trim();
}

export const gmail: Mailer = {
  async fetchNew(known) {
    const client = new ImapFlow({
      host: 'imap.gmail.com', port: 993, secure: true, logger: false,
      auth: { user: process.env.GMAIL_ADDRESS!, pass: (process.env.GMAIL_APP_PASSWORD ?? '').replace(/\s/g, '') },
    });
    const out: Incoming[] = [];
    await client.connect();
    try {
      const boxes = await client.list();
      // A genuine email can land in spam; the sender check below still applies to it.
      for (const path of ['INBOX', boxes.find((b) => b.specialUse === '\\Junk')?.path]) {
        if (!path) continue;
        const lock = await client.getMailboxLock(path);
        try {
          const uids = (await client.search({ since: new Date(Date.now() - 3 * 86400_000) }, { uid: true })) || [];
          if (!uids.length) continue;
          const heads: { uid: number; id: string; from: string }[] = [];
          for await (const m of client.fetch(uids.slice(-100), { envelope: true, uid: true }, { uid: true }))
            heads.push({ uid: m.uid, id: m.envelope?.messageId || `${path}-${m.uid}`, from: (m.envelope?.from?.[0]?.address ?? '').toLowerCase() });
          const seen = await known(heads.map((h) => h.id));
          for (const h of heads.filter((x) => !seen.has(x.id))) {
            // Other people's mail is never opened; only the fact that it arrived is kept.
            if (h.from !== boss()) { out.push({ messageId: h.id, from: h.from, subject: '', text: '', auth: '', automatic: false, date: new Date().toISOString() }); continue; }
            const msg = await client.fetchOne(String(h.uid), { source: true }, { uid: true });
            if (!msg || !msg.source) continue;
            const p = await simpleParser(msg.source);
            const auth = p.headerLines.find((l) => l.key === 'authentication-results')?.line.replace(/^[^:]+:/, '').replace(/\s+/g, ' ') ?? '';
            out.push({
              messageId: h.id, from: (p.from?.value[0]?.address ?? '').toLowerCase(), subject: p.subject ?? '(no subject)',
              text: newText(p.text ?? ''), auth, date: (p.date ?? new Date()).toISOString(),
              automatic: p.headers.has('auto-submitted') && !/^no$/i.test(String(p.headers.get('auto-submitted'))),
            });
          }
        } finally { lock.release(); }
      }
    } finally { await client.logout().catch(() => {}); }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  },
  async send(m) {
    const t = nodemailer.createTransport({
      host: 'smtp.gmail.com', port: 465, secure: true,
      auth: { user: process.env.GMAIL_ADDRESS!, pass: (process.env.GMAIL_APP_PASSWORD ?? '').replace(/\s/g, '') },
    });
    // The only address this system ever writes to.
    await t.sendMail({
      from: `Anchorline Pilot <${process.env.GMAIL_ADDRESS}>`, to: boss(), subject: m.subject, text: m.text, html: m.html,
      ...(m.replyTo ? { inReplyTo: m.replyTo, references: m.replyTo } : {}),
      headers: { 'Auto-Submitted': m.replyTo ? 'auto-replied' : 'auto-generated' },
    });
  },
};

export async function applyDue(db: Db, today: string, log: string[]) {
  for (const c of await db.q(`select * from al.rule_changes where applied_at is null and (effective_date is null or effective_date <= $1) order by id`, [today])) {
    const before = await loadRules(db);
    const { rules: after } = applyRuleChange(before, c.change as RuleChange);
    await setSetting(db, 'rules', after);
    const sells = (c.change as RuleChange).sellNow;
    if (sells.length) {
      const [old] = await db.q(`select value from al.settings where key='sell_now'`);
      await setSetting(db, 'sell_now', [...(old?.value ?? []), ...sells.map((s) => ({ symbol: s.trim().toUpperCase(), reason: `Karthik's instruction: ${c.summary}`, at: new Date().toISOString() }))]);
    }
    await db.q(`update al.rule_changes set applied_at=now(), before=$2::text::jsonb, after=$3::text::jsonb where id=$1`, [c.id, JSON.stringify(before), JSON.stringify(after)]);
    log.push(`Rule change in force: ${c.summary}`);
  }
}

export async function handleMail(
  db: Db, mailer: Mailer, now: Date, log: string[],
  read: (db: Db, i: Parameters<typeof readEmail>[1]) => Promise<EmailReading> = readEmail,
) {
  const own = (process.env.GMAIL_ADDRESS ?? '').toLowerCase();
  const incoming = await mailer.fetchNew(async (ids) =>
    new Set((await db.q(`select message_id from al.emails where message_id in (select jsonb_array_elements_text($1::text::jsonb))`, [JSON.stringify(ids)])).map((r) => r.message_id)));
  let strangers = 0;
  for (const m of incoming) {
    const save = async (outcome: string): Promise<number | null> =>
      (await db.q(`insert into al.emails (at, direction, message_id, from_addr, subject, body, outcome) values ($1::timestamptz,'in',$2,$3,$4,$5,$6) on conflict (message_id) do nothing returning id`,
        [m.date, m.messageId, m.from, m.subject.slice(0, 300), m.text.slice(0, 5000), outcome]))[0]?.id ?? null;

    if (m.from !== boss()) {
      const mine = m.from === own;
      await db.q(`insert into al.emails (direction, message_id, subject, outcome) values ('in',$1,'(not opened)',$2) on conflict (message_id) do nothing`, [m.messageId, mine ? 'Own message' : OTHER_SENDER]);
      if (!mine) strangers++;
      continue;
    }
    if (m.automatic) { await save('Automatic message, no action'); continue; }
    if (!senderVerified(m.from, m.auth)) { await save("Not followed: it shows Karthik's address, but the sender could not be verified"); log.push('Unverified email logged, not followed'); continue; }

    const rules = await loadRules(db);
    const facts = {
      holdings: await db.q(`select symbol, qty, buy_price, headline, reason from al.trades where status in ('open','selling')`),
      recentTrades: await db.q(`select symbol, buy_price, sell_price, pnl, headline, url, reason, exit_reason from al.trades where status='closed' order by sell_at desc limit 20`),
      portfolio: (await db.q(`select at, equity, cash from al.snapshots order by at desc limit 1`))[0] ?? null,
    };
    const r = await read(db, { today: etDate(now), subject: m.subject, body: m.text.slice(0, 8000), rules, facts });

    let outcome: string, reply: string | null = r.reply;
    const follow = r.kind === 'rule_change' && r.written_by !== 'someone_else';
    if (r.written_by === 'someone_else') {
      outcome = `Not followed: written by someone other than Karthik. It asked: ${r.summary}`;
      reply = `This email came from your address but reads as written by someone else, so I have not acted on it. If you want this change, please send it in your own name.\n\nWhat it asked for: ${r.summary}`;
    } else if (r.kind === 'unsafe') {
      outcome = `Declined as unsafe: ${r.summary}`;
      reply = `I have not done this, because it would break the pilot's basic safeguards. The present conditions stay in force.\n\nWhat the email asked for: ${r.summary}`;
    } else if (follow) outcome = `Followed: ${r.summary}`;
    else if (r.kind === 'question') outcome = `Answered: ${r.summary}`;
    else { outcome = `No action needed: ${r.summary}`; reply = null; }

    const id = await save(outcome);
    if (!id) continue;
    if (follow) {
      const { limited } = applyRuleChange(rules, r.change);
      await db.q(`insert into al.rule_changes (email_id, summary, change, effective_date) values ($1,$2,$3::text::jsonb,$4)`, [id, r.summary, JSON.stringify(r.change), r.effective_date]);
      await applyDue(db, etDate(now), log);
      if (limited.length) reply += `\n\nPlease note: ${limited.join('. ')}.`;
    }
    log.push(outcome);
    if (reply) {
      const subject = /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`;
      const text = `Karthik,\n\n${reply}\n\nAnchorline pilot system`;
      try {
        await mailer.send({ subject, text, replyTo: m.messageId });
        await db.q(`insert into al.emails (direction, subject, body, outcome) values ('out',$1,$2,'Reply sent')`, [subject, text]);
      } catch (e: any) { log.push(`Reply could not be sent: ${e.message}`); }
    }
  }
  if (strangers) log.push(`${strangers} email${strangers === 1 ? '' : 's'} from other senders, not opened or followed`);
}
