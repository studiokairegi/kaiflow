// Popup: compact companion to the dashboard (Overview, Messages with quick reply, Links, Live, Settings).
// Every piece of server-provided text is inserted as a text node via h(); there is no innerHTML anywhere in this file.
import { CONFIG } from './config.js';
import { call } from './lib/api.js';
import { clear, h } from './lib/dom.js';
import { blockedHelp, conversationUrl, isValidCode, logoutReachedServer, mergeSettings, money, nextTabIndex, normaliseCode } from './lib/core.js';
import { canSend, groupByDay, mergeMessages, newClientKey, timeLabel } from './lib/chat-logic.js';
import { get, remove, set } from './lib/storage.js';

const root = document.getElementById('app');
const TABS = [['overview', 'Overview'], ['messages', 'Messages'], ['links', 'Links'], ['live', 'Live'], ['settings', 'Settings']];
const S = { token: null, tab: 'overview', settings: mergeSettings(), unread: 0, creator: '', view: 0, timers: [], health: 'ok' };
// Kaistream's dashboard is a workspace inside KairFlow: /?kaistream=<section> (path '' = overview, '/messages' = messages).
const dash = (path = '') => `${CONFIG.APP_URL}/?kaistream=${path.replace(/^\//, '') || 'overview'}`;
const ago = (iso) => { if (!iso) return null; const s = (Date.now() - Date.parse(iso)) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };

// Any request can reveal that this device was removed in the dashboard: fall back to the pairing screen.
async function api(action, payload) {
  const r = await call(action, payload, { token: S.token });
  if (r.status === 200 && S.health === 'blocked') S.health = 'ok';
  if (r.status === 401) { await remove(['token', 'cursor', 'since', 'seen']); S.token = null; render('This device is no longer paired. Pair it again from Settings in the dashboard.'); }
  return r;
}
const stopTimers = () => { S.timers.forEach(clearInterval); S.timers = []; S.view++; };
const link = (text, href) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);

// ---------------------------------------------------------------- pairing
function renderPair(notice) {
  const input = h('input', { id: 'code', placeholder: 'XXXXX-XXXXX', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Pairing code', maxlength: '14' });
  const msg = h('p', { class: 'error small', role: 'alert' }, notice || '');
  const btn = h('button', { class: 'primary', type: 'button' }, 'Connect');
  const go = async () => {
    msg.textContent = '';
    if (!isValidCode(input.value)) { msg.textContent = 'Enter the 10-character code from the dashboard.'; return; }
    btn.disabled = true; btn.textContent = 'Connecting…';
    const r = await call('pair', { code: normaliseCode(input.value), name: `Chrome (${navigator.platform || 'browser'})`.slice(0, 60) });
    if (r.status === 200 && r.json.token) {
      await set({ token: r.json.token, cursor: 0, since: null, seen: [], health: 'ok' }); S.token = r.json.token; S.creator = r.json.creator_name || '';
      chrome.runtime.sendMessage({ type: 'poll-now' }, () => void chrome.runtime.lastError);   // baseline poll: existing messages/donations are not re-announced
      render(); return;
    }
    msg.textContent = r.status === 403 ? blockedHelp(chrome.runtime.id) : (r.json.error || 'Could not connect.'); btn.disabled = false; btn.textContent = 'Connect';
  };
  btn.addEventListener('click', go); input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  return h('div', { class: 'body' },
    h('div', { class: 'center' }, h('div', { class: 'logo', style: 'margin:0 auto 10px;width:44px;height:44px;font-size:22px;border-radius:12px' }, 'K'), h('h1', {}, 'Kairegi Creator'), h('p', { class: 'muted' }, 'Connect this browser to your dashboard to see donations, reply to supporters and get desktop notifications.')),
    h('div', { class: 'card' }, h('ol', { class: 'small muted', style: 'margin:0 0 10px;padding-left:18px' }, h('li', {}, 'Open ', link('Settings in the dashboard', dash('/settings'))), h('li', {}, 'Under “Chrome extension”, press “Generate pairing code”'), h('li', {}, 'Type the code here (valid for 10 minutes, works once)')),
      h('label', { class: 'sr', for: 'code' }, 'Pairing code'), input, msg, h('div', { style: 'margin-top:8px' }, btn)));
}

// ---------------------------------------------------------------- tabs
async function viewOverview(body) {
  body.append(h('p', { class: 'muted center' }, 'Loading…'));
  const v = S.view; const r = await api('status'); if (v !== S.view || r.status === 401) return; clear(body);
  if (r.status !== 200) return body.append(retry(r, () => viewOverview(clear(body))));
  const j = r.json; S.unread = j.unread; const cur = j.currency; const net = (p) => p.gross_minor - p.refunded_minor - p.fees_minor;
  body.append(
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('span', {}, 'Today (net)'), h('b', {}, money(net(j.today), cur)), h('small', {}, `${j.today.count} donation${j.today.count === 1 ? '' : 's'}`)),
      h('div', { class: 'stat' }, h('span', {}, 'Last 7 days (net)'), h('b', {}, money(net(j.week), cur)), h('small', {}, `${j.week.count} donation${j.week.count === 1 ? '' : 's'}`))),
    h('div', { class: 'card' }, h('h3', {}, 'Recent donations'),
      j.recent.length === 0 ? h('p', { class: 'muted small' }, 'No verified donations yet.') : j.recent.map((d) => h('div', { class: 'row' }, h('span', {}, d.name), h('span', {}, h('b', {}, money(d.amount_minor, d.currency)), ' ', h('small', { class: 'muted' }, ago(d.paid_at) || ''))))),
    h('p', { class: 'small muted' }, 'Figures count verified payments only. ', link('Open full dashboard', dash('/overview'))));
}

function retry(r, again) { return h('div', { class: 'center' }, h('p', { class: 'error', role: 'alert' }, r.status === 403 ? blockedHelp(chrome.runtime.id) : (r.json.error || 'Could not load.')), h('button', { type: 'button', onclick: again }, 'Try again')); }

async function viewMessages(body) {
  const list = h('div', {}); const q = h('input', { type: 'search', placeholder: 'Search conversations', 'aria-label': 'Search conversations' });
  body.append(q, list); let t = null;
  const load = async () => {
    const v = S.view; const r = await api('conversations', { search: q.value.trim() || undefined }); if (v !== S.view || r.status === 401) return; clear(list);
    if (r.status !== 200) return list.append(retry(r, load));
    if (!r.json.items.length) return list.append(h('p', { class: 'muted center' }, q.value ? 'No conversations match.' : 'No messages yet. Supporters can message you after a verified donation.'));
    for (const c of r.json.items) list.append(h('button', { class: 'conv', type: 'button', onclick: () => openThread(body, c) },
      h('span', { class: 'top' }, h('span', { class: 'nm' }, c.name, c.blocked ? ' (blocked)' : ''), c.unread ? h('span', { class: 'badge', 'aria-label': `${c.unread} unread` }, c.unread) : null), h('span', { class: 'pv' }, c.last_preview || '')));
  };
  q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 300); });
  list.append(h('p', { class: 'muted center' }, 'Loading…')); await load();
  S.timers.push(setInterval(() => { if (!q.value) load(); }, 15000));
}

async function openThread(body, conv) {
  stopTimers(); clear(body); const v = S.view;
  let messages = []; const outbox = []; let status = 'open'; let blocked = false;
  const thread = h('div', { class: 'thread', role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation' });
  const err = h('p', { class: 'error small', role: 'alert' }, '');
  const ta = h('textarea', { rows: '2', maxlength: '2000', placeholder: 'Write a reply', 'aria-label': 'Reply' });
  const send = h('button', { class: 'primary', type: 'button' }, 'Send');
  const draw = () => {
    clear(thread);
    for (const g of groupByDay(messages)) { thread.append(h('div', { class: 'day' }, g.label)); for (const m of g.items) thread.append(h('div', { class: `msg ${m.sender === 'creator' ? 'mine' : 'theirs'}` }, h('div', { class: 'bubble' }, m.body), h('time', { datetime: m.created_at }, timeLabel(m.created_at)))); }
    for (const o of outbox) thread.append(h('div', { class: 'msg mine pending' }, h('div', { class: 'bubble' }, o.body), h('span', { class: 'state' }, o.failed ? ['Not sent. ', h('button', { class: 'link', type: 'button', onclick: () => attempt(o) }, 'Retry')] : 'Sending…')));
    if (!messages.length && !outbox.length) thread.append(h('p', { class: 'muted center small' }, 'No messages.'));
    thread.scrollTop = thread.scrollHeight;
    send.disabled = blocked || !canSend(ta.value); ta.disabled = blocked;
  };
  const refresh = async () => {
    const r = await api('conversation', { id: conv.id }); if (v !== S.view || r.status === 401) return;
    if (r.status !== 200) { err.textContent = r.json.error || 'Could not load this conversation.'; return; }
    err.textContent = ''; const had = messages.length; messages = mergeMessages(messages, r.json.messages); status = r.json.conversation.status; blocked = r.json.supporter.blocked;
    if (r.json.conversation.unread > 0) api('mark_read', { id: conv.id, unread: false });      // opening a thread reads it
    if (messages.length !== had || !had) draw();
  };
  const attempt = async (o) => {
    o.failed = false; draw();
    const r = await api('reply', { id: conv.id, body: o.body, client_key: o.key }); if (v !== S.view || r.status === 401) return;
    if (r.status === 200) { outbox.splice(outbox.indexOf(o), 1); err.textContent = ''; await refresh(); draw(); chrome.runtime.sendMessage({ type: 'poll-now' }, () => void chrome.runtime.lastError); }
    else if (r.status === 400 || r.status === 403 || r.status === 404) { outbox.splice(outbox.indexOf(o), 1); err.textContent = r.json.error || 'Could not send.'; draw(); }
    else { o.failed = true; err.textContent = r.json.error || 'Could not send. Try again.'; draw(); }
  };
  const submit = () => { if (send.disabled) return; const o = { key: newClientKey(), body: ta.value, failed: false }; ta.value = ''; outbox.push(o); attempt(o); };
  send.addEventListener('click', submit);
  ta.addEventListener('input', () => { send.disabled = blocked || !canSend(ta.value); });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
  body.append(h('div', { class: 'row', style: 'padding-top:0' }, h('button', { class: 'link', type: 'button', onclick: () => render() }, '← All conversations'), link('Open in dashboard', conversationUrl(CONFIG.APP_URL, conv.id))),
    h('h3', {}, conv.name), thread, err, h('div', { class: 'composer' }, ta, send), h('p', { class: 'muted small', hidden: !blocked }, blocked ? 'Unblock this supporter in the dashboard to reply.' : ''));
  draw(); await refresh(); S.timers.push(setInterval(refresh, 5000));
}

async function viewLinks(body) {
  body.append(h('p', { class: 'muted center' }, 'Loading…')); const v = S.view; const r = await api('links'); if (v !== S.view || r.status === 401) return; clear(body);
  if (r.status !== 200) return body.append(retry(r, () => viewLinks(clear(body))));
  const copy = (btn, url) => async () => { try { await navigator.clipboard.writeText(url); btn.textContent = 'Copied'; } catch { btn.textContent = 'Copy failed'; } setTimeout(() => { btn.textContent = 'Copy'; }, 2000); };
  const item = (name, url, meta) => { const b = h('button', { type: 'button' }, 'Copy'); b.addEventListener('click', copy(b, url)); return h('div', { class: 'row' }, h('div', {}, h('div', {}, h('b', {}, name)), h('div', { class: 'small muted' }, meta)), b); };
  body.append(h('div', { class: 'card' }, item('Default donation page', `${CONFIG.APP_URL}/kaistream`, `${r.json.default.count} verified donation${r.json.default.count === 1 ? '' : 's'}`),
    r.json.links.map((l) => item(l.name + (l.is_active ? '' : ' (disabled)'), `${CONFIG.APP_URL}/kaistream/l/${l.slug}`, `${l.count} verified donation${l.count === 1 ? '' : 's'}`))),
    h('p', { class: 'small muted' }, link('Create or edit links in the dashboard', dash('/links'))));
}

async function viewLive(body) {
  body.append(h('p', { class: 'muted center' }, 'Loading…')); const v = S.view; const r = await api('status'); if (v !== S.view || r.status === 401) return; clear(body);
  if (r.status !== 200) return body.append(retry(r, () => viewLive(clear(body))));
  const j = r.json; const seen = j.overlay_last_seen ? (Date.now() - Date.parse(j.overlay_last_seen)) / 1000 : null; const yt = j.youtube;
  body.append(h('div', { class: 'card' },
    h('div', { class: 'row' }, h('span', {}, 'OBS overlay'), h('span', { class: `chip ${seen !== null && seen < 30 ? 'ok' : ''}` }, seen === null ? 'Never connected' : seen < 30 ? 'Connected' : `Last seen ${ago(j.overlay_last_seen)}`)),
    h('div', { class: 'row' }, h('span', {}, 'YouTube'), h('span', { class: `chip ${yt.connected ? (yt.monitoring ? 'ok' : '') : ''}` }, !yt.connected ? 'Not connected' : yt.monitoring ? (yt.live ? 'Monitoring live chat' : 'Monitoring, waiting for a stream') : 'Connected, monitoring off')),
    yt.error ? h('p', { class: 'error small', role: 'alert' }, yt.error) : null,
    h('div', { class: 'row' }, h('span', {}, 'Unread conversations'), h('b', {}, String(j.unread)))),
    h('p', { class: 'small muted' }, 'Kair Chat is in the dashboard; Live Gifting is not available yet. ', link('Manage overlays and YouTube', dash('/overlays'))));
}

async function viewSettings(body) {
  const toggle = (key, label, help) => { const cb = h('input', { type: 'checkbox', id: `t-${key}` }); cb.checked = S.settings[key];
    cb.addEventListener('change', async () => { S.settings = { ...S.settings, [key]: cb.checked }; await set({ settings: S.settings }); });
    return h('div', { class: 'toggle' }, cb, h('label', { for: `t-${key}` }, h('div', {}, label), h('div', { class: 'small muted' }, help))); };
  const out = h('button', { type: 'button' }, 'Disconnect this device');
  const outNote = h('p', { class: 'error small', role: 'alert' }, '');
  let unreached = false;   // E-9: the server could not be told. The first press says so; pressing again disconnects this browser anyway.
  out.addEventListener('click', async () => {
    out.disabled = true;
    if (!unreached) {
      const r = await call('logout', {}, { token: S.token });
      if (!logoutReachedServer(r.status)) { unreached = true; outNote.textContent = 'Could not reach the server, so this device is still listed in the dashboard. Try again later, or disconnect anyway and remove it from Settings in the dashboard.'; out.textContent = 'Disconnect anyway'; out.disabled = false; return; }
    }
    await remove(['token', 'cursor', 'since', 'seen', 'unread']); chrome.action.setBadgeText({ text: '' }); S.token = null; render();
  });
  body.append(h('div', { class: 'card' }, h('h3', {}, 'Notifications'),
    toggle('desktop', 'Desktop notifications', 'Master switch for alerts from this extension.'), toggle('messages', 'New supporter messages', 'Shows the supporter’s name and a short preview (turn previews off in the dashboard).'), toggle('donations', 'New donations', 'Verified payments only.'),
    h('p', { class: 'small muted' }, 'If you also turned on browser push in the dashboard, enable only one of them to avoid seeing the same alert twice. Alerts work while Chrome is running.')),
    h('div', { class: 'card' }, h('h3', {}, 'This device'), h('p', { class: 'small muted' }, 'Disconnecting revokes this extension’s access. You can also revoke devices from Settings in the dashboard.'), out, outNote),
    h('p', { class: 'small muted' }, link('Open full dashboard', dash('/overview')), ' · v', chrome.runtime.getManifest().version));
}
const VIEWS = { overview: viewOverview, messages: viewMessages, links: viewLinks, live: viewLive, settings: viewSettings };

// ---------------------------------------------------------------- shell
function render(notice, focusTab) {
  stopTimers(); clear(root);
  if (!S.token) { chrome.action.setBadgeText({ text: '' }); root.append(h('div', { class: 'head' }, h('div', { class: 'logo' }, 'K'), h('div', { class: 'name' }, 'Kairegi')), renderPair(notice)); return; }
  const body = h('div', { class: 'body', role: 'tabpanel', id: 'panel', tabindex: '0', 'aria-labelledby': `tab-${S.tab}` });  // focusable: a panel with no controls of its own (Overview) must still be reachable by Tab
  // Keyboard pattern for tabs: one Tab stop (roving tabindex); arrows, Home and End move AND select; focus stays on the strip after the popup redraws.
  const onTabKey = (e) => { const n = nextTabIndex(e.key, TABS.findIndex(([id]) => id === S.tab), TABS.length); if (n === null || !e.target.closest('[role=tab]')) return; e.preventDefault(); S.tab = TABS[n][0]; render(undefined, true); };
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Sections', onkeydown: onTabKey }, TABS.map(([id, label]) => h('button', { class: 'tab', type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': 'panel', tabindex: S.tab === id ? '0' : '-1', 'aria-selected': String(S.tab === id), onclick: () => { S.tab = id; render(undefined, true); } },
    label, id === 'messages' && S.unread > 0 ? h('span', { class: 'badge', 'aria-label': `${S.unread} unread` }, S.unread > 99 ? '99+' : S.unread) : null)));
  root.append(h('div', { class: 'head' }, h('div', { class: 'logo' }, 'K'), h('div', { class: 'name' }, S.creator || 'Kairegi'), link('Dashboard', dash('/overview'))),
    S.health === 'blocked' ? h('p', { class: 'error small', role: 'alert', style: 'margin:8px 12px 0' }, blockedHelp(chrome.runtime.id)) : null, tabs, body);
  VIEWS[S.tab](body);
  if (focusTab) tabs.querySelector('[aria-selected="true"]')?.focus();
}

(async () => {
  const st = await get(['token', 'settings', 'unread', 'health']); S.token = st.token || null; S.health = st.health || 'ok';
  // E-10: showing the pairing screen is what "seeing" a revoke means, so clear the "!" badge now.
  if (!S.token) { chrome.action.setBadgeText({ text: '' }); if (st.health === 'revoked') await set({ health: 'unpaired' }); }
  S.settings = mergeSettings(st.settings); S.unread = Number(st.unread) || 0; render(); })();
