// Synthesised alert sounds (Web Audio), so there are no audio files to host or license.
let ctx;
function ac() {
  if (!ctx) ctx = new (window.AudioContext || window['webkitAudioContext'])();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}
function note(freq, at, dur, type, vol) {
  const c = ac(), o = c.createOscillator(), g = c.createGain(), t = c.currentTime + at;
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(vol, 0.0002), t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.05);
}
const SOUNDS = {
  ding: [[880, 0, 0.35, 'sine']],
  chime: [[523, 0, 0.25, 'sine'], [659, 0.12, 0.25, 'sine'], [784, 0.24, 0.25, 'sine'], [1047, 0.36, 0.7, 'sine']],
  fanfare: [[392, 0, 0.18, 'square'], [392, 0.2, 0.18, 'square'], [392, 0.4, 0.18, 'square'], [523, 0.6, 0.55, 'square'], [659, 1.2, 0.2, 'square'], [784, 1.4, 0.9, 'square']],
};
export function play(name, volume = 0.7) {
  try { for (const [f, at, d, ty] of SOUNDS[name] || SOUNDS.ding) note(f, at, d, ty, volume * 0.35); } catch { /* audio blocked: stay silent */ }
}
