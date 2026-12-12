// Date-range presets for the dashboard. Pure and timezone-aware: "today" means today in the creator's timezone,
// not in UTC and not in whatever timezone the browser happens to use.
export const DASH_TZ = 'Africa/Nairobi';
export const PRESETS = [
  { id: 'today', label: 'Today' }, { id: '7d', label: 'Last 7 days' }, { id: '30d', label: 'Last 30 days' }, { id: '90d', label: 'Last 90 days' },
  { id: '6m', label: 'Last 6 months' }, { id: '12m', label: 'Last 12 months' }, { id: 'all', label: 'All time' },
];

function parts(date, tz) {
  const o = {};
  for (const p of new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(date)) o[p.type] = Number(p.value);
  return o;
}
// Offset of tz from UTC at the given instant, in minutes (handles DST zones too).
function offsetMinutes(date, tz) {
  const p = parts(date, tz);
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}
// The UTC instant at which the local calendar day (y, m, d) begins in tz.
function localMidnightUtc(y, m, d, tz) {
  const naive = Date.UTC(y, m - 1, d);                       // treat the local midnight as if it were UTC
  let guess = naive - offsetMinutes(new Date(naive), tz) * 60000;
  guess = naive - offsetMinutes(new Date(guess), tz) * 60000; // re-evaluate once in case the offset changes that day
  return new Date(guess);
}

// -> { from: ISO string | null, to: null }. `to` is open-ended, so a payment made a second ago is included.
export function rangeFor(id, now = new Date(), tz = DASH_TZ) {
  if (id === 'all' || !PRESETS.some((p) => p.id === id)) return { from: null, to: null };
  const { year, month, day } = parts(now, tz);
  let y = year, m = month, d = day;
  if (id === '7d') d -= 6;
  else if (id === '30d') d -= 29;
  else if (id === '90d') d -= 89;
  else if (id === '6m') m -= 6;
  else if (id === '12m') m -= 12;
  const norm = new Date(Date.UTC(y, m - 1, d));              // normalises day/month overflow (e.g. 31 Aug minus 6 months)
  return { from: localMidnightUtc(norm.getUTCFullYear(), norm.getUTCMonth() + 1, norm.getUTCDate(), tz).toISOString(), to: null };
}

// Strip characters that have meaning inside a PostgREST filter string, so a search box cannot alter the query structure.
// An apostrophe is NOT one of them. Names like Ng'ang'a, Wang'ombe and Kang'ethe are common, and phones often store them with a curly
// apostrophe (U+2019), so any apostrophe becomes the single-character wildcard "_" and matches either spelling.
export const sanitizeSearch = (s) => String(s ?? '').replace(/['\u2018\u2019\u02BC]/g, '_').replace(/[,()%*\\:"`;]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

// The calendar day (YYYY-MM-DD) of an instant in the given time zone.
export function dayInTz(date, tz = DASH_TZ) { const p = parts(date, tz); return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`; }
