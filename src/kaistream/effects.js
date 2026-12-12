// Canvas particle effects for the OBS overlay. No assets, no libraries. Returns a stop() function.
export function burst(canvas, kind) {
  const ctx = canvas.getContext('2d');
  const W = (canvas.width = window.innerWidth), H = (canvas.height = window.innerHeight);
  const rnd = (a, b) => a + Math.random() * (b - a);
  const colors = ['#ff5a8a', '#ffd166', '#06d6a0', '#4cc9f0', '#b794f6'];
  const parts = [];
  let raf, timer, spawning = true, last = performance.now();

  const confetti = () => { for (let i = 0; i < 160; i++) parts.push({ k: 'c', x: rnd(0, W), y: rnd(-H * 0.3, 0), vx: rnd(-80, 80), vy: rnd(120, 320), g: 120, r: rnd(5, 10), rot: rnd(0, 6), vr: rnd(-6, 6), life: rnd(3, 5), age: 0, c: colors[i % 5] }); };
  const hearts = () => { for (let i = 0; i < 45; i++) parts.push({ k: 'h', x: rnd(0, W), y: H + 20, vx: 0, vy: -rnd(120, 260), g: 0, r: rnd(20, 40), sway: rnd(0, 6), life: rnd(3.5, 5.5), age: 0 }); };
  const firework = () => {
    const x = rnd(W * 0.15, W * 0.85), y = rnd(H * 0.12, H * 0.5), c = colors[Math.floor(rnd(0, 5))];
    for (let i = 0; i < 70; i++) { const a = (Math.PI * 2 * i) / 70, sp = rnd(80, 300); parts.push({ k: 'f', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, g: 90, r: 3, life: rnd(1, 1.8), age: 0, c }); }
  };

  if (kind === 'confetti') { confetti(); spawning = false; }
  else if (kind === 'hearts') { hearts(); spawning = false; }
  else if (kind === 'fireworks') {
    let n = 0; firework();
    timer = setInterval(() => { firework(); if (++n >= 7) { clearInterval(timer); spawning = false; } }, 450);
  } else return () => {};

  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.05); last = now;
    ctx.clearRect(0, 0, W, H);
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.age += dt; p.vy += p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.age > p.life) { parts.splice(i, 1); continue; }
      ctx.globalAlpha = Math.max(0, 1 - p.age / p.life);
      if (p.k === 'c') { ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot + p.vr * p.age); ctx.fillStyle = p.c; ctx.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2); ctx.restore(); }
      else if (p.k === 'h') { ctx.font = `${p.r}px serif`; ctx.fillText('💖', p.x + Math.sin(p.age * 3 + p.sway) * 24, p.y); }
      else { ctx.fillStyle = p.c; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.3); ctx.fill(); }
    }
    ctx.globalAlpha = 1;
    if (parts.length || spawning) raf = requestAnimationFrame(frame); else ctx.clearRect(0, 0, W, H);
  }
  raf = requestAnimationFrame(frame);
  return () => { clearInterval(timer); cancelAnimationFrame(raf); parts.length = 0; spawning = false; ctx.clearRect(0, 0, W, H); };
}
