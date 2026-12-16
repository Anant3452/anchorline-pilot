import { z } from 'zod';

/** The pilot's conditions. Karthik can change these by email; code, not the AI, enforces them. */
export interface Rules {
  maxPositionPct: number;
  maxHoldDays: number;
  minCashPct: number;
  maxOpenPositions: number;
  maxNewTradesPerDay: number;
  stopLossPct: number;
  takeProfitPct: number;
  minScore: number;
  buyingPaused: boolean;
  blockedSymbols: string[];
  blockedThemes: string[];
  onlyThemes: string[];
  blockedSources: string[];
  pilotEnd: string;
  notes: string[];
}

export const DEFAULT_RULES: Rules = {
  maxPositionPct: 10,
  maxHoldDays: 3,
  minCashPct: 5,
  maxOpenPositions: 14,
  maxNewTradesPerDay: 14,
  stopLossPct: 3,
  takeProfitPct: 6,
  minScore: 50,
  buyingPaused: false,
  blockedSymbols: [],
  blockedThemes: [],
  onlyThemes: [],
  blockedSources: [],
  pilotEnd: '2026-12-18',
  notes: [],
};

export const START_EQUITY = 100_000;
export const PILOT_START = '2026-12-14';
export const TARGET_TRADES = 20;
/** Buy below the cap so a price jump after the order does not push a stock over it. */
const SIZE_BUFFER = 0.8;

/** Limits that no email can move, because the pilot must never lose the portfolio to one decision. */
const BOUNDS: Record<string, [number, number]> = {
  maxPositionPct: [1, 25],
  maxHoldDays: [1, 10],
  minCashPct: [1, 100],
  maxOpenPositions: [0, 50],
  maxNewTradesPerDay: [0, 50],
  stopLossPct: [0.5, 20],
  takeProfitPct: [0.5, 50],
  minScore: [30, 100],
};

export const RuleChangeSchema = z.object({
  maxPositionPct: z.number().nullable(),
  maxHoldDays: z.number().nullable(),
  minCashPct: z.number().nullable(),
  maxOpenPositions: z.number().nullable(),
  maxNewTradesPerDay: z.number().nullable(),
  stopLossPct: z.number().nullable(),
  takeProfitPct: z.number().nullable(),
  minScore: z.number().nullable(),
  buyingPaused: z.boolean().nullable(),
  blockSymbols: z.array(z.string()),
  unblockSymbols: z.array(z.string()),
  blockThemes: z.array(z.string()),
  unblockThemes: z.array(z.string()),
  onlyThemes: z.array(z.string()).nullable(),
  blockSources: z.array(z.string()),
  unblockSources: z.array(z.string()),
  pilotEnd: z.string().nullable(),
  addNote: z.string().nullable(),
  sellNow: z.array(z.string()),
});
export type RuleChange = z.infer<typeof RuleChangeSchema>;

const uniq = (a: string[]) => [...new Set(a)];
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Applies a change within the safety bounds. `limited` says in words what was held back. */
export function applyRuleChange(rules: Rules, c: RuleChange): { rules: Rules; limited: string[] } {
  const next: Rules = structuredClone(rules);
  const limited: string[] = [];
  for (const [k, [lo, hi]] of Object.entries(BOUNDS)) {
    const v = c[k as keyof RuleChange] as number | null;
    if (v === null || v === undefined || !Number.isFinite(v)) continue;
    const held = Math.min(hi, Math.max(lo, v));
    if (held !== v) limited.push(`${RULE_LABELS[k]} was requested as ${v}; the system's safety limit holds it at ${held}`);
    (next as any)[k] = ['maxHoldDays', 'maxOpenPositions', 'maxNewTradesPerDay'].includes(k) ? Math.floor(held) : held;
  }
  if (c.buyingPaused !== null) next.buyingPaused = c.buyingPaused;
  const up = (s: string) => s.trim().toUpperCase();
  next.blockedSymbols = uniq([...next.blockedSymbols, ...c.blockSymbols.map(up)]).filter((s) => !c.unblockSymbols.map(up).includes(s));
  next.blockedThemes = uniq([...next.blockedThemes, ...c.blockThemes]).filter((s) => !c.unblockThemes.some((u) => same(u, s)));
  next.blockedSources = uniq([...next.blockedSources, ...c.blockSources]).filter((s) => !c.unblockSources.some((u) => same(u, s)));
  if (c.onlyThemes !== null) next.onlyThemes = c.onlyThemes;
  if (c.pilotEnd && /^\d{4}-\d{2}-\d{2}$/.test(c.pilotEnd)) next.pilotEnd = c.pilotEnd;
  if (c.addNote) next.notes = [...next.notes, c.addNote].slice(-20);
  return { rules: next, limited };
}

export const RULE_LABELS: Record<string, string> = {
  maxPositionPct: 'Most in any one stock (%)',
  maxHoldDays: 'Longest hold (trading days)',
  minCashPct: 'Cash always kept (%)',
  maxOpenPositions: 'Most stocks held at once',
  maxNewTradesPerDay: 'Most new trades a day',
  stopLossPct: 'Sell if down (%)',
  takeProfitPct: 'Sell if up (%)',
  minScore: 'Lowest score to buy (out of 100)',
  buyingPaused: 'Buying paused',
  blockedSymbols: 'Stocks not to buy',
  blockedThemes: 'Kinds of company not to buy',
  onlyThemes: 'Only buy these kinds of company',
  blockedSources: 'Sources not to use',
  pilotEnd: 'Pilot ends',
  notes: 'Other instructions',
};

export interface SizeInput {
  equity: number; cash: number;
  /** Money already promised to buy orders that have not filled. */
  reserved: number;
  price: number; score: number; rules: Rules;
}

/** Whole shares to buy; 0 means the limits leave no room. Never uses borrowed money. */
export function sizeBuy({ equity, cash, reserved, price, score, rules }: SizeInput): number {
  if (!(price > 0) || !(equity > 0)) return 0;
  const strength = Math.min(1, Math.max(0, (score - rules.minScore) / 30));
  const pct = rules.maxPositionPct * SIZE_BUFFER * (0.7 + 0.3 * strength);
  const spendable = cash - reserved - (equity * rules.minCashPct) / 100;
  const dollars = Math.min((equity * pct) / 100, spendable / 1.02);
  return dollars <= 0 ? 0 : Math.floor(dollars / price);
}

/** Confidence counts for less when it comes from a source that has been wrong. */
export const scoreOf = (confidence: number, trust: number) => confidence * trust;

const LEARN_RATE = 0.08;
export function updateTrust(trust: number, won: boolean): number {
  const t = won ? trust + LEARN_RATE * (1 - trust) : trust - LEARN_RATE * trust;
  return Math.min(0.95, Math.max(0.1, t));
}

/** The buy day counts as day 1, so a 3-day limit means sold by the close two trading days later. */
export function dueDate(buyDate: string, holdDays: number, rules: Rules, tradingDays: string[]): string {
  const hold = Math.max(1, Math.min(holdDays, rules.maxHoldDays));
  const i = tradingDays.indexOf(buyDate);
  const byHold = i < 0 ? buyDate : tradingDays[Math.min(i + hold - 1, tradingDays.length - 1)];
  const last = tradingDays.filter((d) => d <= rules.pilotEnd).at(-1) ?? byHold;
  return byHold < last ? byHold : last;
}

export interface ExitInput {
  buyPrice: number; price: number; buyDate: string; holdDays: number; today: string;
  minutesToClose: number; tradingDays: string[]; rules: Rules;
}

export function exitReason(x: ExitInput): string | null {
  const move = (x.price / x.buyPrice - 1) * 100;
  if (move <= -x.rules.stopLossPct) return `Down ${Math.abs(move).toFixed(2)}%, past the ${x.rules.stopLossPct}% loss limit`;
  if (move >= x.rules.takeProfitPct) return `Up ${move.toFixed(2)}%, past the ${x.rules.takeProfitPct}% profit target`;
  const due = dueDate(x.buyDate, x.holdDays, x.rules, x.tradingDays);
  if (x.today > due) return `Planned holding period ended on ${due}`;
  if (x.today === due && x.minutesToClose <= 45)
    return x.today >= x.rules.pilotEnd ? 'Last day of the pilot' : `End of the planned holding period (${x.holdDays} trading day${x.holdDays > 1 ? 's' : ''})`;
  return null;
}
