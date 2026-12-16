/** US market times are in New York time; everything is stored in UTC. */
const parts = (d: Date, tz: string) =>
  Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(d).map((p) => [p.type, p.value]),
  );

export function etDate(d: Date): string {
  const p = parts(d, 'America/New_York');
  return `${p.year}-${p.month}-${p.day}`;
}

/** New York wall time ("2026-12-16", "09:30") to a UTC instant, daylight saving included. */
export function etToUtc(date: string, hhmm: string): Date {
  const guess = new Date(`${date}T${hhmm}:00Z`);
  const p = parts(guess, 'America/New_York');
  const shown = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
  return new Date(guess.getTime() + (guess.getTime() - shown));
}

export const ist = (d: Date | string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(d)) + ' IST';

export const longDate = (ymd: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${ymd}T12:00:00Z`));

export const MIN = 60_000;
