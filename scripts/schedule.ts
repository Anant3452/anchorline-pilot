/** Asks Supabase to wake the system every five minutes. Running it again replaces the old schedule. */
import './env';
import { getDb } from '../src/lib/db';
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
async function main() {
  const url = process.env.APP_URL?.replace(/\/$/, ''), secret = process.env.CRON_SECRET;
  if (!url || !secret) throw new Error('APP_URL or CRON_SECRET is blank in .env.local');
  const db = getDb();
  await db.q('create extension if not exists pg_cron');
  await db.q('create extension if not exists pg_net');
  const headers = JSON.stringify({ Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' });
  const job = `select net.http_post(url := ${lit(url + '/api/tick')}, headers := ${lit(headers)}::jsonb, body := '{}'::jsonb, timeout_milliseconds := 280000)`;
  await db.q(`select cron.schedule('anchorline-tick', '*/5 * * * *', $1)`, [job]);
  console.log(`Scheduled: ${url}/api/tick every 5 minutes.`);
}
main().then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });
