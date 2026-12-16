/** Copies the settings file to the linked Vercel project. Values go through stdin, so they never show on screen. */
import './env';
import { spawnSync } from 'node:child_process';
import { NEEDED, OPTIONAL, stopIfMissing } from './env';
stopIfMissing();
for (const k of [...Object.keys(NEEDED), ...OPTIONAL]) {
  const v = process.env[k]?.trim();
  if (!v) continue;
  const r = spawnSync('vercel', ['env', 'add', k, 'production', '--force'], { input: v, encoding: 'utf8' });
  if (r.status !== 0) { console.log(`Could not copy ${k}: ${r.stderr.replaceAll(v, '***').slice(-300)}`); process.exit(1); }
  console.log(`Copied ${k}`);
}
