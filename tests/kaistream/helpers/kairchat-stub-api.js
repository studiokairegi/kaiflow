// Stand-in for src/api.js in the Kair Chat component test: a fake database behind supabase.rpc.
export const money = (m, c) => `${c} ${m / 100}`;
export const db = { events: [], calls: [], hidden: new Set(), replayResult: true };
export const supabase = {
  async rpc(name, args) {
    db.calls.push([name, args]);
    if (name === 'kair_chat_feed') {
      const rows = db.events.filter((e) => (args.p_before == null || e.id < args.p_before) && (!args.p_source || e.source === args.p_source))
        .sort((a, b) => b.id - a.id).slice(0, args.p_limit).map((e) => ({ ...e, hidden: db.hidden.has(e.id) }));
      return { data: rows, error: null };
    }
    if (name === 'kair_chat_set_hidden') { if (args.p_hidden) db.hidden.add(args.p_event_id); else db.hidden.delete(args.p_event_id); return { data: null, error: null }; }
    if (name === 'replay_event') return { data: db.replayResult, error: null };
    return { data: true, error: null };
  },
};
