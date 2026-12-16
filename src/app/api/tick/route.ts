import { timingSafeEqual } from 'node:crypto';
import { tick } from '@/lib/tick';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';

async function run(req: Request) {
  const want = Buffer.from(`Bearer ${process.env.CRON_SECRET ?? ''}`), got = Buffer.from(req.headers.get('authorization') ?? '');
  if (!process.env.CRON_SECRET || want.length !== got.length || !timingSafeEqual(want, got)) return new Response('Not allowed', { status: 401 });
  try { return Response.json(await tick()); }
  catch (e: any) { console.error(e); return Response.json({ ok: false, log: [String(e?.message ?? e)] }, { status: 500 }); }
}
export const GET = run;
export const POST = run;
