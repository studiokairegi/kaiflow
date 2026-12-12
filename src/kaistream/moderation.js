// Everything shown or spoken on stream passes through here. Links are always removed; blocked words are masked.
const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function clean(text, blocked = []) {
  let t = String(text ?? '').replace(/https?:\/\/\S+|www\.\S+/gi, '[link removed]').slice(0, 250);
  for (const w of blocked || []) {
    const word = String(w).trim();
    if (word.length < 2) continue;
    t = t.replace(new RegExp(esc(word), 'gi'), (m) => '•'.repeat(m.length));
  }
  return t.trim();
}
