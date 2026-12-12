// Optional text-to-speech via the browser's speechSynthesis. Availability inside OBS's embedded browser varies: test it.
const CUR = { KES: 'Kenyan shillings', USD: 'dollars', EUR: 'euros', GBP: 'pounds', NGN: 'naira', ZAR: 'rand', GHS: 'cedis' };
export const currencyWords = (c) => CUR[c] || c;
export function speak(text, volume = 0.8) {
  if (!('speechSynthesis' in window) || !text) return;
  const u = new SpeechSynthesisUtterance(text);
  u.volume = Math.min(1, Math.max(0, volume));
  window.speechSynthesis.speak(u);
}
export const stopSpeaking = () => { try { window.speechSynthesis?.cancel(); } catch { /* ignore */ } };
