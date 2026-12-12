// Chart buckets for "Donations over time". The database only returns days that HAD donations; a bar chart on that list hides quiet days
// (bars sit side by side whatever the calendar says) and draws one bar per active day however long the period is. This fills every empty
// day with zero and groups long periods by week or month. Pure, so the sums can be tested: bucketing never changes the totals.
import { DASH_TZ, dayInTz } from './ranges.js';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const utc = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const iso = (t) => t.toISOString().slice(0, 10);
const addDays = (day, n) => { const t = utc(day); t.setUTCDate(t.getUTCDate() + n); return iso(t); };
const diffDays = (a, b) => Math.round((Number(utc(b)) - Number(utc(a))) / 86400000);
const mondayOf = (day) => addDays(day, -((utc(day).getUTCDay() + 6) % 7));
const firstOfMonth = (day) => `${day.slice(0, 7)}-01`;
const nextMonth = (first) => { const t = utc(first); t.setUTCMonth(t.getUTCMonth() + 1); return iso(t); };
const dm = (day) => `${Number(day.slice(8))} ${MON[Number(day.slice(5, 7)) - 1]}`;

export const UNIT_FOR = (spanDays) => (spanDays <= 62 ? 'day' : spanDays <= 200 ? 'week' : 'month');

// daily: [{ day: 'YYYY-MM-DD', gross_minor, count }], from: ISO instant or null (all time), now: current instant.
// -> { unit, rows: [{ key, label, title, gross_minor, count }] }, oldest first, no gaps.
export function bucketDaily(daily, { from = null, now = new Date(), tz = DASH_TZ } = {}) {
  const byDay = new Map();
  for (const d of daily || []) { const k = String(d.day).slice(0, 10); const e = byDay.get(k) || { gross_minor: 0, count: 0 }; e.gross_minor += Number(d.gross_minor) || 0; e.count += Number(d.count) || 0; byDay.set(k, e); }
  const days = [...byDay.keys()].sort();
  let end = dayInTz(now, tz); let start = from ? dayInTz(new Date(from), tz) : days[0] || end;
  if (days.length && days[0] < start) start = days[0];                 // never drop real data
  if (days.length && days[days.length - 1] > end) end = days[days.length - 1];
  const unit = UNIT_FOR(diffDays(start, end) + 1);
  const keyOf = (day) => (unit === 'day' ? day : unit === 'week' ? mondayOf(day) : firstOfMonth(day));
  const rows = new Map();
  const make = (key) => ({ key, label: unit === 'month' ? `${MON[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}` : dm(key),
    title: unit === 'day' ? key : unit === 'week' ? `Week of ${key}` : `${MON[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`, gross_minor: 0, count: 0 });
  for (let k = keyOf(start); k <= keyOf(end); k = unit === 'day' ? addDays(k, 1) : unit === 'week' ? addDays(k, 7) : nextMonth(k)) rows.set(k, make(k));
  for (const [day, v] of byDay) { const r = rows.get(keyOf(day)); r.gross_minor += v.gross_minor; r.count += v.count; }
  return { unit, rows: [...rows.values()] };
}
