// Date helpers. All metric days are UTC (SCOPE section 8), shown with the label "UTC".

export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function rangeDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

export type RangeKey = '7' | '30' | '90' | 'month';

export const RANGE_LABELS: Record<RangeKey, string> = {
  '7': 'Last 7 days',
  '30': 'Last 30 days',
  '90': 'Last 90 days',
  month: 'This month',
};

export function rangeFor(key: RangeKey, today = todayUtc()): { from: string; to: string; prevFrom: string; prevTo: string } {
  const from = key === 'month' ? today.slice(0, 8) + '01' : addDays(today, -(Number(key) - 1));
  const len = rangeDays(from, today).length;
  return { from, to: today, prevFrom: addDays(from, -len), prevTo: addDays(from, -1) };
}

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function shortDay(day: string, long: boolean): string {
  const d = new Date(day + 'T00:00:00Z');
  return long ? `${d.getUTCDate()} ${MO[d.getUTCMonth()]}` : WD[d.getUTCDay()];
}
