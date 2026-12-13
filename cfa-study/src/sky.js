// Animated backgrounds ("moods"). Everything is drawn in code on one canvas behind the app:
// no images, no internet, nothing to download. Each mood is an engine with init() and frame().

export const MOODS = [
  { id: 'paper',     name: 'Paper',          note: 'Calm cream journal, no motion', dark: false },
  { id: 'nebula',    name: 'Nebula',         note: 'Purple and teal clouds, twinkling stars', dark: true, accent: '#a993ff', accent2: '#6fd6e8', base: '#0c0a24' },
  { id: 'aurora',    name: 'Aurora',         note: 'Green northern-light ribbons', dark: true, accent: '#4fe0a6', accent2: '#79c7ff', base: '#02100f' },
  { id: 'galaxy',    name: 'Galaxy',         note: 'A slowly turning spiral and a planet', dark: true, accent: '#6fb3ff', accent2: '#ffb36b', base: '#030614' },
  { id: 'warp',      name: 'Warp',           note: 'Black and white stars drifting toward you', dark: true, accent: '#c9d4ff', accent2: '#9fb0d8', base: '#000000' },
  { id: 'starrain',  name: 'Star rain',      note: 'Cyan light falling onto a glowing horizon', dark: true, accent: '#3fd0ff', accent2: '#7d9bff', base: '#020512' },
  { id: 'fireflies', name: 'Firefly forest', note: 'Gold and blue fireflies among dark trees', dark: true, accent: '#f5c45a', accent2: '#7fd4ff', base: '#04101d' },
  { id: 'neon',      name: 'Neon veins',     note: 'Electric blue lines with pulses of light', dark: true, accent: '#4f9dff', accent2: '#b27dff', base: '#01030b' },
  { id: 'shore',     name: 'Glow shore',     note: 'Milky Way over a glowing sea', dark: true, accent: '#3fe3d2', accent2: '#9a8cff', base: '#03040d' },
];
export const moodById = (id) => MOODS.find((m) => m.id === id) || MOODS[0];

// ---------- small helpers ----------
function rng(seed) { // deterministic, so a mood looks the same every time you open it
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function canvas(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
function glowSprite(rgb, size = 64, core = 0.35) {
  const c = canvas(size, size), g = c.getContext('2d'), r = size / 2;
  const grd = g.createRadialGradient(r, r, 0, r, r, r);
  grd.addColorStop(0, `rgba(255,255,255,1)`);
  grd.addColorStop(core * 0.4, `rgba(${rgb},0.95)`);
  grd.addColorStop(core, `rgba(${rgb},0.35)`);
  grd.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = grd; g.fillRect(0, 0, size, size);
  return c;
}
function sparkleSprite(rgb, size = 96) {
  const c = glowSprite(rgb, size, 0.18), g = c.getContext('2d'), r = size / 2;
  g.globalCompositeOperation = 'lighter';
  for (const [dx, dy] of [[1, 0], [0, 1]]) {
    const grd = g.createLinearGradient(r - dx * r, r - dy * r, r + dx * r, r + dy * r);
    grd.addColorStop(0, `rgba(${rgb},0)`); grd.addColorStop(0.5, `rgba(255,255,255,0.9)`); grd.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = grd;
    if (dx) g.fillRect(0, r - 0.8, size, 1.6); else g.fillRect(r - 0.8, 0, 1.6, size);
  }
  return c;
}
function makeStars(rand, n, w, h, opts = {}) {
  const { yMax = 1, big = 0.03 } = opts;
  return Array.from({ length: n }, () => ({
    x: rand() * w, y: rand() * h * yMax, r: 0.4 + rand() ** 3 * 1.6, a: 0.35 + rand() * 0.65,
    ph: rand() * 6.28, sp: 0.6 + rand() * 2.2, big: rand() < big,
  }));
}
function drawStars(g, stars, t, sprite, tint = '255,255,255') {
  g.fillStyle = `rgb(${tint})`;
  for (const s of stars) {
    const a = s.a * (0.55 + 0.45 * Math.sin(t * s.sp + s.ph));
    if (s.big && sprite) {
      const z = 10 + s.r * 9;
      g.globalAlpha = a; g.drawImage(sprite, s.x - z / 2, s.y - z / 2, z, z);
    } else {
      g.globalAlpha = a; g.fillRect(s.x - s.r / 2, s.y - s.r / 2, s.r, s.r);
    }
  }
  g.globalAlpha = 1;
}
function fill(g, w, h, stops, x0 = 0, y0 = 0, x1 = 0, y1 = h) {
  const grd = g.createLinearGradient(x0, y0, x1, y1);
  stops.forEach(([o, c]) => grd.addColorStop(o, c));
  g.fillStyle = grd; g.fillRect(0, 0, w, h);
}
// Soft colour clouds, drawn small then stretched (stretching blurs them for free).
function cloudLayer(rand, w, h, palette, count, scale = 6) {
  const c = canvas(w / scale, h / scale), g = c.getContext('2d');
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < count; i++) {
    const [rgb, amax] = palette[Math.floor(rand() * palette.length)];
    const x = rand() * c.width, y = rand() * c.height, r = (0.08 + rand() * 0.3) * Math.max(c.width, c.height);
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, `rgba(${rgb},${amax * (0.4 + rand() * 0.6)})`); grd.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = grd; g.fillRect(0, 0, c.width, c.height);
  }
  return c;
}
function shootingStar(g, s, t) { // s: {t0, x, y, dx, dy, len}
  const p = (t - s.t0) / 1.1; if (p < 0 || p > 1) return;
  const x = s.x + s.dx * p, y = s.y + s.dy * p;
  const grd = g.createLinearGradient(x, y, x - s.dx * 0.25, y - s.dy * 0.25);
  grd.addColorStop(0, `rgba(255,255,255,${0.9 * (1 - p)})`); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.strokeStyle = grd; g.lineWidth = 1.4; g.beginPath(); g.moveTo(x, y); g.lineTo(x - s.dx * 0.25, y - s.dy * 0.25); g.stroke();
}

// ---------- engines ----------
const ENGINES = {
  nebula: {
    init(w, h, rand) {
      const pal = [['110,60,210', 0.3], ['60,35,160', 0.34], ['50,160,190', 0.24], ['180,100,220', 0.2], ['35,80,170', 0.26]];
      return { c1: cloudLayer(rand, w * 1.2, h * 1.2, pal, 24), c2: cloudLayer(rand, w * 1.2, h * 1.2, pal, 14, 8),
        stars: makeStars(rand, Math.round(w * h / 3500), w, h, { big: 0.025 }), sp: sparkleSprite('200,180,255'), shoot: null, rand };
    },
    frame(g, s, t, w, h) {
      fill(g, w, h, [[0, '#0b0820'], [0.5, '#15103a'], [1, '#081a2c']], 0, 0, w, h);
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.75; g.drawImage(s.c1, -w * 0.1 + Math.sin(t * 0.03) * w * 0.04, -h * 0.1 + Math.cos(t * 0.025) * h * 0.03, w * 1.2, h * 1.2);
      g.globalAlpha = 0.4 + 0.15 * Math.sin(t * 0.2); g.drawImage(s.c2, -w * 0.1 - Math.sin(t * 0.02) * w * 0.05, -h * 0.1, w * 1.2, h * 1.2);
      g.globalAlpha = 1;
      drawStars(g, s.stars, t, s.sp, '235,230,255');
      if (!s.shoot || t - s.shoot.t0 > 9 + s.rand() * 6) s.shoot = { t0: t + 2, x: s.rand() * w, y: s.rand() * h * 0.4, dx: w * 0.25, dy: h * 0.12 };
      shootingStar(g, s.shoot, t);
      g.globalCompositeOperation = 'source-over';
    },
  },

  aurora: {
    init(w, h, rand) {
      const k = 4, buf = canvas(w / k, h / k);
      const ribbons = [
        { col: '70,255,170', y0: 0.75, slope: -0.55, amp: 0.06, f: 2.1, sp: 0.12, wide: 1.0 },
        { col: '40,210,190', y0: 0.62, slope: -0.5, amp: 0.05, f: 2.7, sp: -0.09, wide: 0.7 },
        { col: '120,255,140', y0: 0.88, slope: -0.6, amp: 0.07, f: 1.6, sp: 0.07, wide: 0.8 },
        { col: '90,170,255', y0: 0.45, slope: -0.4, amp: 0.04, f: 3.1, sp: 0.1, wide: 0.5 },
      ];
      return { k, buf, ribbons, stars: makeStars(rand, Math.round(w * h / 3000), w, h, { big: 0.02 }), sp: sparkleSprite('190,255,230') };
    },
    frame(g, s, t, w, h) {
      fill(g, w, h, [[0, '#01080b'], [0.55, '#031614'], [1, '#020a10']], 0, 0, w, h);
      drawStars(g, s.stars, t, s.sp, '225,255,245');
      const b = s.buf.getContext('2d'), bw = s.buf.width, bh = s.buf.height;
      b.clearRect(0, 0, bw, bh); b.globalCompositeOperation = 'lighter'; b.lineCap = 'round';
      for (const r of s.ribbons) {
        for (const [lw, a] of [[bw * 0.09 * r.wide, 0.05], [bw * 0.045 * r.wide, 0.08], [bw * 0.015 * r.wide, 0.18]]) {
          b.beginPath();
          for (let i = 0; i <= 40; i++) {
            const u = i / 40, x = u * bw;
            const y = (r.y0 + r.slope * u + r.amp * Math.sin(u * r.f * 6.28 + t * r.sp * 6) + 0.02 * Math.sin(u * 13 + t * 0.7)) * bh;
            i ? b.lineTo(x, y) : b.moveTo(x, y);
          }
          b.strokeStyle = `rgba(${r.col},${a * (0.8 + 0.2 * Math.sin(t * 0.5 + r.f))})`; b.lineWidth = lw; b.stroke();
        }
      }
      g.globalCompositeOperation = 'lighter'; g.imageSmoothingEnabled = true;
      g.drawImage(s.buf, 0, 0, w, h);
      g.globalCompositeOperation = 'source-over';
    },
  },

  galaxy: {
    init(w, h, rand) {
      const n = Math.min(4200, Math.round(w * h / 240));
      const parts = Array.from({ length: n }, () => {
        const arm = Math.floor(rand() * 3), d = 0.04 + rand() ** 1.25 * 0.96;
        const col = d < 0.12 ? [255, 245, 230] : rand() < 0.12 ? [255, 170, 90] : rand() < 0.5 ? [90, 170, 255] : [80, 230, 255];
        return { d, a0: arm * 2.094 + d * 4.4 + (rand() - 0.5) * (0.5 + d * 0.9), sz: 0.7 + rand() * 1.6, al: 0.2 + rand() * 0.6, col: `rgb(${col})` };
      });
      const halo = cloudLayer(rand, w, h, [['40,90,220', 0.35], ['20,140,220', 0.3], ['120,60,200', 0.2]], 18, 8);
      return { parts, halo, core: glowSprite('130,190,255', 256, 0.3), warm: glowSprite('255,170,90', 128, 0.25),
        stars: makeStars(rand, Math.round(w * h / 3200), w, h, { big: 0.03 }), sp: sparkleSprite('255,200,170') };
    },
    frame(g, s, t, w, h) {
      fill(g, w, h, [[0, '#02030c'], [1, '#060c22']], 0, 0, w, h);
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.7; g.drawImage(s.halo, 0, 0, w, h); g.globalAlpha = 1;
      drawStars(g, s.stars, t, s.sp);
      const cx = w * 0.4, cy = h * 0.52, R = Math.max(w, h) * 0.55, tilt = -0.95, squash = 0.42;
      const ct = Math.cos(tilt), st = Math.sin(tilt);
      for (const p of s.parts) {
        const ang = p.a0 + t * 0.05 / (0.25 + p.d);
        const ex = Math.cos(ang) * p.d * R, ey = Math.sin(ang) * p.d * R * squash;
        const x = cx + ex * ct - ey * st, y = cy + ex * st + ey * ct;
        g.globalAlpha = p.al; g.fillStyle = p.col; g.fillRect(x, y, p.sz, p.sz);
      }
      g.globalAlpha = 0.9; const cs = R * 0.55; g.drawImage(s.core, cx - cs / 2, cy - cs / 2, cs, cs);
      g.globalAlpha = 0.5; g.drawImage(s.warm, cx - cs / 4, cy - cs / 4, cs / 2, cs / 2);
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
      // planet in the lower left, gently bobbing
      const pr = Math.min(w, h) * 0.12, px = w * 0.16, py = h * 0.82 + Math.sin(t * 0.3) * 6;
      const pg = g.createRadialGradient(px + pr * 0.45, py - pr * 0.45, pr * 0.1, px, py, pr);
      pg.addColorStop(0, '#2c4a6e'); pg.addColorStop(0.55, '#0d1a2e'); pg.addColorStop(1, '#03060d');
      g.fillStyle = pg; g.beginPath(); g.arc(px, py, pr, 0, 6.29); g.fill();
      g.strokeStyle = 'rgba(255,190,120,.55)'; g.lineWidth = 2; g.beginPath(); g.arc(px, py, pr - 1, -1.9, 0.2); g.stroke();
    },
  },

  warp: {
    init(w, h, rand) {
      const n = Math.min(700, Math.round(w * h / 1500));
      return { rand, pts: Array.from({ length: n }, () => ({ x: (rand() - 0.5) * 2, y: (rand() - 0.5) * 2, z: rand(), b: 0.5 + rand() * 0.5 })),
        glow: glowSprite('170,190,255', 256, 0.2), sp: sparkleSprite('220,230,255') };
    },
    frame(g, s, t, w, h, dt) {
      g.fillStyle = 'rgba(0,0,0,1)'; g.fillRect(0, 0, w, h);
      const cx = w / 2, cy = h / 2, F = Math.max(w, h) * 0.5;
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.25 + 0.05 * Math.sin(t * 0.4); g.drawImage(s.glow, cx - F * 0.5, cy - F * 0.5, F, F); g.globalAlpha = 1;
      g.lineCap = 'round';
      for (const p of s.pts) {
        const z0 = p.z; p.z -= dt * 0.06;
        if (p.z <= 0.02) { p.z = 1; p.x = (s.rand() - 0.5) * 2; p.y = (s.rand() - 0.5) * 2; continue; }
        const x1 = cx + p.x / p.z * F * 0.5, y1 = cy + p.y / p.z * F * 0.5;
        const x0 = cx + p.x / Math.min(1, z0 + 0.04) * F * 0.5, y0 = cy + p.y / Math.min(1, z0 + 0.04) * F * 0.5;
        const a = Math.min(1, (1 - p.z) * 1.4) * p.b;
        g.strokeStyle = `rgba(225,232,255,${a})`; g.lineWidth = Math.max(0.5, (1 - p.z) * 2.4);
        g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
        if (p.z < 0.12 && p.b > 0.95) { const z = 18; g.globalAlpha = a; g.drawImage(s.sp, x1 - z / 2, y1 - z / 2, z, z); g.globalAlpha = 1; }
      }
      g.globalCompositeOperation = 'source-over';
    },
  },

  starrain: {
    init(w, h, rand) {
      const streak = canvas(6, 128), sg = streak.getContext('2d');
      const grd = sg.createLinearGradient(0, 0, 0, 128);
      grd.addColorStop(0, 'rgba(60,200,255,0)'); grd.addColorStop(0.85, 'rgba(80,210,255,0.85)'); grd.addColorStop(1, 'rgba(235,250,255,1)');
      sg.fillStyle = grd; sg.fillRect(2, 0, 2, 128);
      sg.fillStyle = 'rgba(80,210,255,0.15)'; sg.fillRect(0, 40, 6, 88);
      const n = Math.min(320, Math.round(w / 4));
      return { rand, streak, drops: Array.from({ length: n }, () => ({ x: rand() * w, y: rand() * h, len: 20 + rand() ** 2 * 140, v: 40 + rand() * 120, a: 0.25 + rand() * 0.75 })),
        stars: makeStars(rand, Math.round(w * h / 4000), w, h, { big: 0.02 }), sp: sparkleSprite('150,220,255') };
    },
    frame(g, s, t, w, h, dt) {
      fill(g, w, h, [[0, '#010309'], [0.6, '#02081c'], [0.9, '#04245a'], [1, '#0a62b8']]);
      drawStars(g, s.stars, t, s.sp, '200,235,255');
      g.globalCompositeOperation = 'lighter';
      for (const d of s.drops) {
        d.y += d.v * dt;
        if (d.y - d.len > h) { d.y = -s.rand() * 80; d.x = s.rand() * w; }
        const depth = 0.35 + 0.65 * Math.min(1, d.y / h);
        g.globalAlpha = d.a * depth; g.drawImage(s.streak, d.x - 3, d.y - d.len, 6, d.len);
      }
      g.globalAlpha = 1;
      const hz = g.createLinearGradient(0, h * 0.82, 0, h);
      hz.addColorStop(0, 'rgba(40,160,255,0)'); hz.addColorStop(1, `rgba(60,200,255,${0.35 + 0.08 * Math.sin(t * 0.8)})`);
      g.fillStyle = hz; g.fillRect(0, h * 0.82, w, h * 0.18);
      g.globalCompositeOperation = 'source-over';
    },
  },

  fireflies: {
    init(w, h, rand) {
      // dark tree silhouettes on both sides, drawn once
      const trees = canvas(w, h), tg = trees.getContext('2d');
      tg.strokeStyle = '#010509'; tg.lineCap = 'round';
      const branch = (x, y, len, ang, wd, depth) => {
        if (depth > 7 || wd < 0.5) return;
        const x2 = x + Math.cos(ang) * len, y2 = y + Math.sin(ang) * len;
        tg.lineWidth = wd; tg.beginPath(); tg.moveTo(x, y); tg.lineTo(x2, y2); tg.stroke();
        const n = depth < 2 ? 1 : 2;
        for (let i = 0; i < n + (rand() < 0.3 ? 1 : 0); i++) branch(x2, y2, len * (0.65 + rand() * 0.2), ang + (rand() - 0.5) * (depth < 2 ? 0.25 : 1.1), wd * 0.68, depth + 1);
      };
      const nt = Math.max(4, Math.round(w / 220));
      for (let i = 0; i < nt; i++) {
        const side = i % 2 ? 1 : 0, x = side ? w * (0.78 + rand() * 0.24) : w * (rand() * 0.22);
        tg.globalAlpha = 0.55 + rand() * 0.45;
        branch(x, h + 10, h * (0.22 + rand() * 0.12), -1.5708 + (rand() - 0.5) * 0.2, 10 + rand() * 16, 0);
      }
      tg.globalAlpha = 1;
      const n = Math.min(120, Math.round(w * h / 9000));
      return { trees, gold: glowSprite('255,200,90', 64, 0.3), blue: glowSprite('120,210,255', 64, 0.3),
        flies: Array.from({ length: n }, () => ({ x: rand() * w, y: h * (0.25 + rand() * 0.75), ph: rand() * 6.28, f: 0.2 + rand() * 0.5, r: 3 + rand() ** 2 * 14, blue: rand() < 0.35 })),
        stars: makeStars(rand, Math.round(w * h / 5000), w, h, { yMax: 0.55, big: 0.03 }), sp: sparkleSprite('200,230,255'),
        haze: cloudLayer(rand, w, h, [['40,110,180', 0.35], ['30,80,140', 0.3], ['90,140,200', 0.2]], 14, 8) };
    },
    frame(g, s, t, w, h) {
      fill(g, w, h, [[0, '#06182e'], [0.5, '#0a2238'], [1, '#03080f']]);
      g.globalCompositeOperation = 'lighter'; g.globalAlpha = 0.8; g.drawImage(s.haze, 0, 0, w, h); g.globalAlpha = 1;
      drawStars(g, s.stars, t, s.sp, '220,235,255');
      g.globalCompositeOperation = 'source-over'; g.drawImage(s.trees, 0, 0);
      g.globalCompositeOperation = 'lighter';
      for (const f of s.flies) {
        const x = f.x + Math.sin(t * f.f + f.ph) * 40 + Math.sin(t * f.f * 0.37 + f.ph * 2) * 60;
        const y = f.y + Math.cos(t * f.f * 0.8 + f.ph) * 30;
        g.globalAlpha = 0.25 + 0.75 * Math.max(0, Math.sin(t * f.f * 2.2 + f.ph)) ** 2;
        const z = f.r * 2.4; g.drawImage(f.blue ? s.blue : s.gold, x - z / 2, y - z / 2, z, z);
      }
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    },
  },

  neon: {
    init(w, h, rand) {
      const nodes = Array.from({ length: Math.max(14, Math.round(w * h / 45000)) }, () => ({ x: rand() * w, y: rand() * h }));
      const edges = [];
      const maxd = Math.max(w, h) * 0.28;
      nodes.forEach((a, i) => {
        const near = nodes.map((b, j) => ({ j, d: Math.hypot(a.x - b.x, a.y - b.y) })).filter((o) => o.j > i && o.d < maxd).sort((p, q) => p.d - q.d).slice(0, 2);
        for (const { j } of near) {
          // jagged lightning path between two nodes (midpoint displacement)
          let pts = [[a.x, a.y], [nodes[j].x, nodes[j].y]];
          for (let k = 0; k < 4; k++) {
            const out = [pts[0]];
            for (let m = 1; m < pts.length; m++) {
              const [x0, y0] = pts[m - 1], [x1, y1] = pts[m], len = Math.hypot(x1 - x0, y1 - y0);
              out.push([(x0 + x1) / 2 + (rand() - 0.5) * len * 0.35, (y0 + y1) / 2 + (rand() - 0.5) * len * 0.35], pts[m]);
            }
            pts = out;
          }
          let L = 0; const acc = [0]; for (let m = 1; m < pts.length; m++) { L += Math.hypot(pts[m][0] - pts[m - 1][0], pts[m][1] - pts[m - 1][1]); acc.push(L); }
          edges.push({ pts, acc, L, ph: rand(), v: 0.08 + rand() * 0.15, purple: rand() < 0.25 });
        }
      });
      const net = canvas(w, h), ng = net.getContext('2d');
      ng.globalCompositeOperation = 'lighter'; ng.lineJoin = 'round'; ng.lineCap = 'round';
      for (const e of edges) {
        const col = e.purple ? '170,110,255' : '60,140,255';
        for (const [lw, a] of [[10, 0.05], [4, 0.18], [1.4, 0.75]]) {
          ng.beginPath(); e.pts.forEach(([x, y], m) => (m ? ng.lineTo(x, y) : ng.moveTo(x, y)));
          ng.strokeStyle = `rgba(${col},${a})`; ng.lineWidth = lw; ng.stroke();
        }
      }
      const nodeGlow = glowSprite('110,180,255', 96, 0.25);
      for (const n of nodes) ng.drawImage(nodeGlow, n.x - 24, n.y - 24, 48, 48);
      return { net, edges, pulse: glowSprite('170,220,255', 64, 0.3), stars: makeStars(rand, Math.round(w * h / 6000), w, h, { big: 0 }) };
    },
    frame(g, s, t, w, h) {
      fill(g, w, h, [[0, '#01030b'], [1, '#040a1e']], 0, 0, w, h);
      drawStars(g, s.stars, t, null, '150,180,255');
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.55 + 0.25 * Math.sin(t * 0.6) + 0.08 * Math.sin(t * 7.3) * (Math.sin(t * 0.37) > 0.92 ? 1 : 0);
      g.drawImage(s.net, 0, 0); g.globalAlpha = 1;
      for (const e of s.edges) {
        const d = (((t * e.v + e.ph) % 1) + 1) % 1 * e.L;
        let m = 1; while (m < e.acc.length - 1 && e.acc[m] < d) m++;
        const seg = e.acc[m] - e.acc[m - 1] || 1, u = (d - e.acc[m - 1]) / seg;
        const x = e.pts[m - 1][0] + (e.pts[m][0] - e.pts[m - 1][0]) * u, y = e.pts[m - 1][1] + (e.pts[m][1] - e.pts[m - 1][1]) * u;
        g.globalAlpha = 0.9; g.drawImage(s.pulse, x - 14, y - 14, 28, 28);
      }
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    },
  },

  shore: {
    init(w, h, rand) {
      const band = canvas(w / 6, h / 6), bg = band.getContext('2d');
      bg.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 80; i++) { // Milky Way band from top-right to the left horizon
        const u = rand(), x = band.width * (1 - u) + (rand() - 0.5) * band.width * 0.12, y = band.height * (0.02 + u * 0.55) + (rand() - 0.5) * band.height * 0.1;
        const r = band.width * (0.05 + rand() * 0.07), col = rand() < 0.3 ? '190,150,255' : rand() < 0.5 ? '140,160,255' : '210,210,255';
        const grd = bg.createRadialGradient(x, y, 0, x, y, r); grd.addColorStop(0, `rgba(${col},${0.05 + rand() * 0.08})`); grd.addColorStop(1, `rgba(${col},0)`);
        bg.fillStyle = grd; bg.fillRect(0, 0, band.width, band.height);
      }
      const dense = Array.from({ length: Math.round(w * h / 1800) }, () => {
        const u = rand(); return { x: w * (1 - u) + (rand() - 0.5) * w * 0.16, y: h * (0.02 + u * 0.55) + (rand() - 0.5) * h * 0.12, r: 0.4 + rand() ** 3 * 1.4, a: 0.2 + rand() * 0.6, ph: rand() * 6.28, sp: 0.5 + rand() * 2 };
      });
      return { band, dense, stars: makeStars(rand, Math.round(w * h / 4000), w, h, { yMax: 0.65, big: 0.02 }), sp: sparkleSprite('200,200,255'),
        dot: glowSprite('80,255,240', 32, 0.3), sparks: Array.from({ length: 90 }, () => ({ u: rand(), k: Math.floor(rand() * 3), ph: rand() * 6.28 })) };
    },
    frame(g, s, t, w, h) {
      fill(g, w, h, [[0, '#04040f'], [0.6, '#0b0f2a'], [0.66, '#05121c'], [1, '#02070c']]);
      g.globalCompositeOperation = 'lighter';
      g.drawImage(s.band, 0, 0, w, h);
      drawStars(g, s.stars, t, s.sp, '230,230,255'); drawStars(g, s.dense, t, null, '220,215,255');
      const sea = h * 0.66;
      const wave = (k, x) => sea + (h - sea) * (0.18 + k * 0.27) + Math.sin(x / w * 9 + t * (0.6 + k * 0.15) + k) * (6 + k * 5) + Math.sin(x / w * 23 - t * 0.9) * 3;
      for (let k = 0; k < 3; k++) {
        const breathe = 0.6 + 0.4 * Math.sin(t * 0.7 + k * 1.7);
        for (const [lw, a] of [[18, 0.06], [7, 0.16], [2, 0.85]]) {
          g.beginPath();
          for (let i = 0; i <= 60; i++) { const x = i / 60 * w; const y = wave(k, x); i ? g.lineTo(x, y) : g.moveTo(x, y); }
          g.strokeStyle = `rgba(70,240,230,${a * breathe * (0.5 + k * 0.25)})`; g.lineWidth = lw; g.stroke();
        }
      }
      for (const p of s.sparks) {
        const x = ((p.u + t * 0.01 * (p.k + 1)) % 1) * w, y = wave(p.k, x) + 4;
        g.globalAlpha = Math.max(0, Math.sin(t * 1.5 + p.ph)) * 0.9; g.drawImage(s.dot, x - 6, y - 6, 12, 12);
      }
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    },
  },
};

// ---------- the running background ----------
// motion: 'on' | 'slow' | 'still'.  calm(): returns a 0–1 factor (lower while reading).
export function startSky(cv, { mood, motion, calm }) {
  const eng = ENGINES[mood];
  const g = cv.getContext('2d');
  let state = null, w = 0, h = 0, raf = 0, last = 0, t = 0, stopped = false;
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const size = () => {
    w = window.innerWidth; h = window.innerHeight;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    state = eng.init(w, h, rng(1234 + mood.length * 99));
    eng.frame(g, state, t, w, h, 0);
  };
  const speed = motion === 'slow' ? 0.4 : motion === 'still' ? 0 : 1;
  const loop = (now) => {
    raf = requestAnimationFrame(loop);
    if (document.hidden) { last = now; return; }
    if (now - last < 33) return; // ~30 frames a second is plenty and saves battery
    const dt = Math.min(0.1, (now - (last || now)) / 1000) * speed * calm();
    last = now; t += dt;
    eng.frame(g, state, t, w, h, dt);
  };
  let rt = 0;
  const onResize = () => { clearTimeout(rt); rt = setTimeout(() => { if (!stopped) size(); }, 200); };
  size();
  if (speed > 0) raf = requestAnimationFrame(loop);
  window.addEventListener('resize', onResize);
  return () => { stopped = true; cancelAnimationFrame(raf); window.removeEventListener('resize', onResize); };
}

// One still frame for the little preview tiles in the picker.
export function drawThumb(cv, mood) {
  const eng = ENGINES[mood];
  const g = cv.getContext('2d');
  if (!eng) { g.fillStyle = '#f4efe6'; g.fillRect(0, 0, cv.width, cv.height); return; }
  const w = 360, h = 240; // draw at a phone-ish size, then shrink, so it looks like the real thing
  const tmp = canvas(w, h), tg = tmp.getContext('2d');
  const s = eng.init(w, h, rng(1234 + mood.length * 99));
  eng.frame(tg, s, 3, w, h, 0);
  g.drawImage(tmp, 0, 0, cv.width, cv.height);
}
