import type { MetricUnit, Verdict } from '@evals/shared';

export const pct = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? 'n/a' : (v * 100).toFixed(digits) + '%');
export const usd = (v: number | null | undefined, digits = 4) => (v === null || v === undefined ? 'n/a' : '$' + v.toFixed(digits));
export const secs = (ms: number | null | undefined) => (ms === null || ms === undefined ? 'n/a' : (ms / 1000).toFixed(1) + ' s');

/** Formats a metric value in its unit. `delta` adds an explicit sign (for effects). */
export function fmtMetric(unit: MetricUnit, v: number | null | undefined, delta = false): string {
  if (v === null || v === undefined || Number.isNaN(v)) return 'n/a';
  const sign = delta ? (v >= 0 ? '+' : '-') : v < 0 ? '-' : '';
  const a = Math.abs(v);
  switch (unit) {
    case 'fraction':
    case 'score':
      return sign + (a * 100).toFixed(1) + ' pts';
    case 'usd':
    case 'usd_per_success':
      return sign + '$' + a.toFixed(4);
    case 'ms':
      return sign + (a / 1000).toFixed(1) + ' s';
    default:
      return sign + a.toFixed(1);
  }
}
/** An absolute level (not a difference): a pass rate is shown as a percentage, not as points. */
export function fmtLevel(unit: MetricUnit, v: number | null | undefined): string {
  if (unit === 'fraction' || unit === 'score') return pct(v, 1);
  return fmtMetric(unit, v);
}

export const verdictLabel: Record<Verdict, string> = {
  better: 'Better',
  worse: 'Worse',
  no_detectable_difference: 'No detectable difference',
  inconclusive: 'Inconclusive',
  not_enough_data: 'Not enough data',
};
export const verdictClass: Record<Verdict, string> = {
  better: 'bg-emerald-100 text-emerald-900 border-emerald-300',
  worse: 'bg-red-100 text-red-900 border-red-300',
  no_detectable_difference: 'bg-slate-100 text-slate-800 border-slate-300',
  inconclusive: 'bg-amber-50 text-amber-900 border-amber-300',
  not_enough_data: 'bg-amber-50 text-amber-900 border-amber-300',
};
/** Solid badge and accent stripe per verdict, for headers (the pale `verdictClass` is for inline notes). */
export const verdictBadge: Record<Verdict, string> = {
  better: 'bg-emerald-600 text-white border-emerald-600',
  worse: 'bg-rose-600 text-white border-rose-600',
  no_detectable_difference: 'bg-slate-600 text-white border-slate-600',
  inconclusive: 'bg-amber-500 text-white border-amber-500',
  not_enough_data: 'bg-amber-500 text-white border-amber-500',
};
export const verdictStripe: Record<Verdict, string> = {
  better: 'border-l-emerald-500',
  worse: 'border-l-rose-500',
  no_detectable_difference: 'border-l-slate-400',
  inconclusive: 'border-l-amber-400',
  not_enough_data: 'border-l-amber-400',
};
export const verdictText: Record<Verdict, string> = {
  better: 'text-emerald-700',
  worse: 'text-rose-700',
  no_detectable_difference: 'text-slate-700',
  inconclusive: 'text-amber-700',
  not_enough_data: 'text-amber-700',
};
export const fmtP = (p: number | null | undefined) => (p === null || p === undefined ? 'n/a' : p < 0.001 ? '< 0.001' : p.toFixed(3));
/** Dates are shown in Indian Standard Time with AM/PM, whatever the viewer's own time zone. */
const istFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
export const when = (iso: string | null) =>
  iso ? istFormat.format(new Date(iso)).replace(/\b(am|pm)\b/, (m) => m.toUpperCase()) + ' IST' : 'n/a';

/**
 * A task set gets a new version whenever its files change, and old versions are kept because earlier experiments ran on
 * them. The newest version of each key is the current one; the list is split so screens can lead with those.
 */
export function splitVersions<T extends { key: string; createdAt: string }>(sets: T[]): { current: T[]; older: T[] } {
  const newest = new Map<string, T>();
  for (const t of sets) if (!newest.has(t.key) || t.createdAt > newest.get(t.key)!.createdAt) newest.set(t.key, t);
  const current = [...newest.values()].sort((a, b) => a.key.localeCompare(b.key));
  return { current, older: sets.filter((t) => newest.get(t.key) !== t) };
}
