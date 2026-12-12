import React from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

// Same chart library as KairFlow (recharts), styled with the shared tokens. The data is also available as a table
// ("View data") so the chart is not the only way to read the numbers.
// `rows` come from bucketDaily(): every period is present (empty ones are zero) and long periods are grouped by week or month.
export default function DailyChart({ rows: buckets, unit = 'day', currency, format }) {
  const rows = buckets.map((b) => ({ day: b.label, gross: b.gross_minor / 100, count: b.count, full: b.title }));
  const heading = unit === 'day' ? 'Day' : unit === 'week' ? 'Week' : 'Month';
  return (
    <div>
      <p className="muted dx-fine" style={{ marginTop: 0 }}>Each bar is one {unit}. A {unit} with no donations counts as zero.</p>
      <div role="img" aria-label={`Donations in ${currency} by ${unit}, ${rows.length} ${unit}s`} style={{ width: '100%', height: 220 }}>
        <ResponsiveContainer>
          <BarChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="var(--kf-line)" vertical={false} />
            <XAxis dataKey="day" tick={{ fill: 'var(--kf-muted)', fontSize: 12 }} axisLine={{ stroke: 'var(--kf-line)' }} tickLine={false} />
            <YAxis tick={{ fill: 'var(--kf-muted)', fontSize: 12 }} axisLine={false} tickLine={false} width={48} />
            <Tooltip cursor={{ fill: 'var(--kf-hover)' }} contentStyle={{ background: 'var(--kf-raise)', border: '1px solid var(--kf-line-strong)', borderRadius: 8, color: 'var(--kf-ink)' }}
              formatter={(v, _n, p) => [format(Math.round(Number(v) * 100)), `${p.payload.count} donation${p.payload.count === 1 ? '' : 's'}`]} labelFormatter={(_l, p) => p?.[0]?.payload?.full ?? ''} />
            <Bar dataKey="gross" fill="var(--kf-accent)" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <details className="dx-fine"><summary>View data</summary>
        <div className="dx-table"><table><thead><tr><th scope="col">{heading}</th><th scope="col">Donations</th><th scope="col">Gross</th></tr></thead>
          <tbody>{buckets.map((b) => <tr key={b.key}><td>{b.title}</td><td>{b.count}</td><td>{format(b.gross_minor)}</td></tr>)}</tbody></table></div>
      </details>
    </div>
  );
}
