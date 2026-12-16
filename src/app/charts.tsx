'use client';
import { useEffect, useRef, useState } from 'react';

const money = (n: number, d = 2) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const when = (s: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(s));
const day = (t: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' }).format(new Date(t));

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(720);
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setW(e.contentRect.width));
    if (ref.current) o.observe(ref.current);
    return () => o.disconnect();
  }, []);
  return [ref, w] as const;
}

export function ValueChart({ points, start, label }: { points: { at: string; equity: number }[]; start: number; label: string }) {
  const [ref, w] = useWidth();
  const [hit, setHit] = useState<number | null>(null);
  if (points.length < 2) return <p className="empty">The chart appears once the system has recorded the portfolio a few times.</p>;
  const H = 240, L = 72, R = 12, T = 34, B = 26;
  const xs = points.map((p) => Date.parse(p.at)), ys = points.map((p) => p.equity);
  const x0 = xs[0], x1 = xs.at(-1)!;
  const pad = Math.max((Math.max(...ys, start) - Math.min(...ys, start)) * 0.15, start * 0.001);
  const lo = Math.min(...ys, start) - pad, hi = Math.max(...ys, start) + pad;
  const x = (t: number) => L + ((t - x0) / (x1 - x0 || 1)) * (w - L - R), y = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const pick = (cx: number) => {
    let best = 0;
    xs.forEach((t, i) => { if (Math.abs(x(t) - cx) < Math.abs(x(xs[best]) - cx)) best = i; });
    setHit(best);
  };
  const ticks = [0.1, 0.5, 0.9].map((f) => lo + (hi - lo) * f);
  return (
    <div className="chart" ref={ref}>
      <svg height={H} role="img" tabIndex={0} aria-label={`${label}: from ${money(ys[0])} to ${money(ys.at(-1)!)}`}
        onPointerMove={(e) => pick(e.clientX - e.currentTarget.getBoundingClientRect().left)} onPointerLeave={() => setHit(null)} onBlur={() => setHit(null)}
        onKeyDown={(e) => { if (e.key === 'ArrowLeft') setHit((h) => Math.max(0, (h ?? points.length) - 1)); if (e.key === 'ArrowRight') setHit((h) => Math.min(points.length - 1, (h ?? -1) + 1)); }}>
        {ticks.map((t) => <g key={t}><line x1={L} x2={w - R} y1={y(t)} y2={y(t)} stroke="var(--line)" /><text x={L - 8} y={y(t) + 4} textAnchor="end" fontSize="13" fill="var(--soft)">{money(t, 0)}</text></g>)}
        <line x1={L} x2={w - R} y1={y(start)} y2={y(start)} stroke="var(--soft)" strokeDasharray="4 4" />
        <text x={w - R} y={y(start) - 6} textAnchor="end" fontSize="13" fill="var(--soft)">Start</text>
        <path d={points.map((_, i) => `${i ? 'L' : 'M'}${x(xs[i]).toFixed(1)},${y(ys[i]).toFixed(1)}`).join('')} fill="none" stroke="var(--series)" strokeWidth="2" strokeLinejoin="round" />
        <text x={L} y={H - 6} fontSize="13" fill="var(--soft)">{day(x0)}</text>
        {day(x0) !== day(x1) && <text x={w - R} y={H - 6} textAnchor="end" fontSize="13" fill="var(--soft)">{day(x1)}</text>}
        {hit !== null && <g><line x1={x(xs[hit])} x2={x(xs[hit])} y1={T} y2={H - B} stroke="var(--soft)" /><circle cx={x(xs[hit])} cy={y(ys[hit])} r="5" fill="var(--series)" stroke="var(--card)" strokeWidth="2" /></g>}
      </svg>
      {hit !== null && <div className="tip" style={{ left: Math.min(Math.max(x(xs[hit]), 75), w - 75) }}><b>{money(ys[hit])}</b><span className="soft">{when(points[hit].at)}</span></div>}
    </div>
  );
}
