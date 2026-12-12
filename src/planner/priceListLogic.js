export const JPY_RATE = 161;
export const TARGET_MARGIN = 0.35;
const ALIASES = { genga: "key animation", "原画": "key animation", "動画": "douga", doga: "douga", dōga: "douga",
  satsuei: "compositing", "撮影": "compositing", shiage: "coloring", "仕上げ": "coloring", nigen: "second key",
  "第二原画": "second key", inbetween: "in-between", bg: "background", sfx: "sound effect" };
const norm = (s) => String(s).toLowerCase().replace(/colour/g, "color");

export function searchServices(rows, query) {
  const q = norm(query.trim());
  if (!q) return rows;
  // match what was typed or its alias, so "genga" also finds "Layout + Genga package"
  const variants = (text) => [text, ALIASES[text]].filter(Boolean);
  const matches = (text) =>
    variants(q).some((v) => text.includes(v)) || q.split(/\s+/).every((w) => variants(w).some((v) => text.includes(v)));
  const byName = rows.filter((r) => matches(norm(`${r.name} ${r.unit}`)));
  // category is only a fallback, otherwise "key animation" pulls in everything under Animation
  return byName.length ? byName : rows.filter((r) => matches(norm(`${r.category} ${r.name} ${r.unit}`)));
}

/** @typedef {[number, number]} Range  A [low, high] amount in USD. */

// Prices and costs come from jsonb columns, so check the shape before doing arithmetic on them.
// Anything other than two finite numbers (numeric strings are accepted, as the arithmetic already did) is treated as missing.
/**
 * @param {unknown} value
 * @returns {Range | null}
 */
export function toRange(value) {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const toNumber = (v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
  const low = toNumber(value[0]);
  const high = toNumber(value[1]);
  return Number.isFinite(low) && Number.isFinite(high) ? [low, high] : null;
}

// price and cost are [low, high] in USD. Without a cost, show the most you can pay and still hold the target margin.
/**
 * @param {Range} price
 * @param {Range | null} [cost]
 * @returns {{ pay: Range, profit: Range, margin: Range }}
 */
export function economics(price, cost) {
  /** @type {Range} */
  const pay = cost || [price[0] * (1 - TARGET_MARGIN), price[1] * (1 - TARGET_MARGIN)];
  // a cost range pairs low with low and high with high, which is how the price list derives its prices
  const [lo, hi] = [[price[0], pay[0]], [price[1], pay[1]]];
  return {
    pay,
    profit: [lo[0] - lo[1], hi[0] - hi[1]],
    margin: [(lo[0] - lo[1]) / lo[0], (hi[0] - hi[1]) / hi[0]],
  };
}

// roundDown is for "pay up to", so the ceiling shown never breaks the target margin
/**
 * @param {Range} range
 * @param {string} currency
 * @param {boolean} [roundDown]
 * @returns {string}
 */
export function money([a, b], currency, roundDown = false) {
  const f = (v) => {
    const step = currency === "JPY" ? 1 : 100;
    const n = (currency === "JPY" ? v * JPY_RATE : v) * step;
    const r = (roundDown ? Math.floor(n + 1e-6) : Math.round(n)) / step;
    const digits = Number.isInteger(r) ? 0 : 2;
    const text = Math.abs(r).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    return `${r < 0 ? "-" : ""}${currency === "JPY" ? "¥" : "$"}${text}`;
  };
  return a === b ? f(a) : `${f(a)} to ${f(b)}`;
}
