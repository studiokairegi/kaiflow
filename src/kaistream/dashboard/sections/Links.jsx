import React, { useCallback, useEffect, useState } from 'react';
import { money, supabase } from '../../api.js';
import { useDash } from '../context.js';
import { Chip, CopyField, EmptyState, PageHeader, Panel } from '../ui.jsx';

import { EMPTY, slugify, slugifyTyping, toPayload, validateLinkForm } from '../linkform.js';

export function LinksView({ data, cur, origin, form, setForm, onSave, onEdit, saving, error, limits }) {
  const fmt = (m) => money(m, cur);
  return (
    <>
      <PageHeader title="Donation Links" blurb="Every link uses the same verified Paystack checkout. A link only changes the suggested amounts, limits and message box shown on the page." />
      <Panel title="Default donation page" id="ln-default">
        <CopyField label="Link" value={`${origin}/kaistream`} />
        {data && <p className="muted dx-fine">{data.default.count} verified donation{data.default.count === 1 ? '' : 's'} · {fmt(data.default.gross_minor)}</p>}
      </Panel>

      <Panel title="Your links" id="ln-list">
        {!data ? <p className="muted">Loading…</p> : data.links.length === 0 ? <EmptyState title="No custom links yet">Create one below, for example one per campaign or merch drop.</EmptyState> : (
          <ul className="dx-links">
            {data.links.map((l) => (
              <li key={l.id}>
                <div className="dx-links-head"><b>{l.name}</b><Chip kind={l.is_active ? 'ok' : 'idle'}>{l.is_active ? 'Active' : 'Disabled'}</Chip></div>
                <CopyField label={`Link for ${l.name}`} value={`${origin}/kaistream/l/${l.slug}`} />
                <p className="muted dx-fine">{l.count} verified donation{l.count === 1 ? '' : 's'} · {fmt(l.gross_minor)}
                  {l.suggested_amounts ? ` · suggested ${l.suggested_amounts.join(', ')}` : ''}{l.min_amount_minor ? ` · min ${fmt(l.min_amount_minor)}` : ''}{l.max_amount_minor ? ` · max ${fmt(l.max_amount_minor)}` : ''}{l.allow_message ? '' : ' · no message box'}</p>
                <button type="button" aria-label={`Edit ${l.name}`} onClick={() => onEdit(l)}>Edit</button>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title={form.id ? 'Edit link' : 'New link'} id="ln-form">
        <form onSubmit={(e) => { e.preventDefault(); onSave(); }}>
          <div className="grid">
            <label>Name<input id="ln-name" required maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, slug: form.id || form.slugTouched ? form.slug : slugify(e.target.value) })} /></label>
            <label>Link address{form.id ? ' (cannot change)' : ''}<input required disabled={!!form.id} pattern="[a-z0-9][a-z0-9\-]{1,38}[a-z0-9]" title="3 to 40 lowercase letters, numbers or hyphens" value={form.slug} onChange={(e) => setForm({ ...form, slug: slugifyTyping(e.target.value), slugTouched: true })} onBlur={() => setForm({ ...form, slug: slugify(form.slug) })} /></label>
            <label>Suggested amounts ({cur}, comma separated)<input placeholder="200, 500, 1000" value={form.suggested} onChange={(e) => setForm({ ...form, suggested: e.target.value })} /></label>
            <label>Minimum ({cur}, optional)<input type="number" min={limits.min} max={limits.max} step="1" value={form.min} onChange={(e) => setForm({ ...form, min: e.target.value })} /></label>
            <label>Maximum ({cur}, optional)<input type="number" min={limits.min} max={limits.max} step="1" value={form.max} onChange={(e) => setForm({ ...form, max: e.target.value })} /></label>
            <label className="check"><input type="checkbox" checked={form.allow_message} onChange={(e) => setForm({ ...form, allow_message: e.target.checked })} /> Show the message box</label>
            <label className="check"><input type="checkbox" checked={form.is_active} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} /> Link is active</label>
          </div>
          <p className="muted dx-fine">Amounts must stay within your overall limits ({fmt(limits.min * 100)} to {fmt(limits.max * 100)}). Leave a field empty to use the default.</p>
          {error && <p className="error" role="alert">{error}</p>}
          <p className="dx-actions">
            <button className="primary dx-auto" disabled={saving}>{saving ? 'Saving…' : form.id ? 'Save changes' : 'Create link'}</button>
            {form.id && <button type="button" onClick={() => setForm(EMPTY)}>Cancel</button>}
          </p>
        </form>
      </Panel>
    </>
  );
}

export default function Links() {
  const { creator, setNote } = useDash();
  const [data, setData] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    const { data: d, error: e } = await supabase.rpc('dashboard_links');
    if (e) setError(e.message); else setData(d);
  }, []);
  useEffect(() => { load(); }, [load]);
  const limits = { min: Math.ceil((creator?.min_amount_minor ?? 5000) / 100), max: Math.floor((creator?.max_amount_minor ?? 50000000) / 100) };

  // Moving to a link's form: focus its first field (a keyboard or screen-reader user pressing "Edit" must land in the form, not stay on the button).
  useEffect(() => { if (form.id) document.getElementById('ln-name')?.focus(); }, [form.id]);

  async function onSave() {
    const problems = validateLinkForm(form, limits);
    if (problems.length) { setError(problems.join(' ')); return; }   // say what is wrong in plain words before asking the server
    setSaving(true); setError('');
    const { error: e } = await supabase.rpc('save_donation_link', { p: toPayload(form) });
    setSaving(false);
    if (e) { setError(e.message); return; }
    setNote(form.id ? 'Link saved.' : 'Link created.'); setForm(EMPTY); load();
  }
  const onEdit = (l) => { setForm({ id: l.id, name: l.name, slug: l.slug, suggested: (l.suggested_amounts || []).join(', '), min: l.min_amount_minor ? String(l.min_amount_minor / 100) : '', max: l.max_amount_minor ? String(l.max_amount_minor / 100) : '', allow_message: l.allow_message, is_active: l.is_active }); };
  return <LinksView data={data} cur={creator?.currency || 'KES'} origin={window.location.origin} form={form} setForm={setForm} onSave={onSave} onEdit={onEdit} saving={saving} error={error} limits={limits} />;
}
