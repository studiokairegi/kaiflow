import { useEffect, useState } from "react";
import { supabase } from "../supabaseClient.js";
import { searchServices, economics, money, toRange, TARGET_MARGIN } from "./priceListLogic.js";
import "./priceList.css";

const TIERS = ["economy", "standard", "premium"];
const cap = (s) => s[0].toUpperCase() + s.slice(1);

export default function PriceList() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [tier, setTier] = useState("standard");
  const [currency, setCurrency] = useState("USD");

  useEffect(() => {
    supabase.from("studio_price_list").select("*").order("sort").then(({ data, error: e }) => {
      if (e) setError("Couldn't load the price list. Check that migration_studio_price_list.sql has been run.");
      setRows(data || []);
    });
  }, []);

  const saveCost = async (row, value) => {
    const costs = { ...row.costs };
    if (value === "") delete costs[tier];
    else {
      const n = Number(value) / (currency === "JPY" ? 161 : 1);
      if (!Number.isFinite(n) || n < 0) return setError(`Enter a cost of 0 or more for ${row.name}.`);
      costs[tier] = [n, n];
    }
    const { error: e } = await supabase.from("studio_price_list").update({ costs }).eq("user_id", row.user_id).eq("sort", row.sort);
    if (e) return setError(`Your cost for ${row.name} wasn't saved. Try again.`);
    setError("");
    setRows((all) => all.map((r) => (r.sort === row.sort ? { ...r, costs } : r)));
  };

  if (!rows) return <p className="pl-msg">Loading price list…</p>;
  const shown = searchServices(rows, query).filter((r) => !category || r.category === category);

  return (
    <div className="pl">
      <div className="pl-bar">
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search douga, key animation, compositing…" aria-label="Search services" />
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {[...new Set(rows.map((r) => r.category))].map((c) => <option key={c}>{c}</option>)}
        </select>
        <select value={tier} onChange={(e) => setTier(e.target.value)} aria-label="Tier">
          {TIERS.map((t) => <option key={t} value={t}>{cap(t)}</option>)}
        </select>
        <select value={currency} onChange={(e) => setCurrency(e.target.value)} aria-label="Currency">
          <option>USD</option><option>JPY</option>
        </select>
      </div>
      {error && <p className="pl-msg" role="alert">{error}</p>}
      {!error && !rows.length && <p className="pl-msg">No price list is set up for this account.</p>}
      {rows.length > 0 && !shown.length && <p className="pl-msg">No service matches. Try a shorter word or choose All categories.</p>}
      {shown.length > 0 && (
        <div className="pl-scroll">
          <table>
            <thead><tr><th>Service</th><th>Client price</th><th>Artist payment</th><th>Profit</th><th>Margin</th></tr></thead>
            <tbody>
              {shown.map((r) => {
                const price = toRange(r[tier]);
                const cost = toRange(r.costs?.[tier]);
                const e = price && economics(price, cost);
                const low = e && e.margin[0] < TARGET_MARGIN - 0.005;
                const shownCost = cost && cost[0] === cost[1] ? Math.round(cost[0] * (currency === "JPY" ? 161 : 1) * 100) / 100 : "";
                return (
                  <tr key={r.sort}>
                    <th scope="row">{r.name}<small>{r.unit}{r.note ? `. ${r.note}` : ""}</small></th>
                    {!e ? <td colSpan={4}>{r.note ? "Quoted case by case" : `No ${tier} rate`}</td> : (
                      <>
                        <td>{money(price, currency)}</td>
                        <td>
                          <small>{cost ? `Your cost ${money(cost, currency)}` : `Pay up to ${money(e.pay, currency, true)}`}</small>
                          <input key={`${tier}-${currency}-${shownCost}`} type="number" min="0" step="any" defaultValue={shownCost}
                            placeholder="Agreed rate" aria-label={`Agreed rate for ${r.name}`}
                            onBlur={(ev) => { if (ev.target.value !== String(shownCost)) saveCost(r, ev.target.value); }}
                            onKeyDown={(ev) => ev.key === "Enter" && ev.currentTarget.blur()} />
                        </td>
                        <td>{money(e.profit, currency)}{!cost && <small>at target</small>}</td>
                        <td className={low ? "pl-low" : ""}>
                          {[...new Set(e.margin.map((m) => `${Math.round(m * 100)}%`))].join(" to ")}
                          {low && <small>below 35%</small>}
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
