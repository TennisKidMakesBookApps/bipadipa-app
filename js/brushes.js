'use strict';
/* Brush engine. A stroke stamps "dabs" (small tip images) along a smoothed curve into the stroke canvas.
   The finished stroke is then merged into the layer with the brush opacity, so a stroke never
   darkens where it overlaps itself (like a real marker pass).

   Brush type fields:
     tip      round | pixel | flat | spray | soft | soft-edge | grain | chalk
     spacing  distance between dabs, as a fraction of the size
     pSize    smallest size at zero pressure (1 = pressure does not change size)
     pAlpha   how much pressure changes dab opacity (0 = not at all)
     flow     opacity of each dab
     rotate   randomly rotate each dab (for textured tips)            */
const BRUSH_TYPES = {
  pen:         { name: 'Pen', tip: 'round', spacing: 0.05, pSize: 0.25 },
  pencil:      { name: 'Pencil', tip: 'grain', spacing: 0.1, pSize: 0.55, pAlpha: 0.6, flow: 0.9, rotate: true },
  brush:       { name: 'Brush', tip: 'soft-edge', hardness: 0.72, spacing: 0.04, pSize: 0.04 },
  ink:         { name: 'Ink', tip: 'round', spacing: 0.04, pSize: 0.02 },
  marker:      { name: 'Marker', tip: 'round', spacing: 0.04, pSize: 1, opacity: 0.5 },
  airbrush:    { name: 'Airbrush', tip: 'soft', spacing: 0.06, pSize: 1, pAlpha: 0.7, flow: 0.1, opacity: 0.8 },
  crayon:      { name: 'Crayon', tip: 'chalk', spacing: 0.1, pSize: 0.75, pAlpha: 0.3, rotate: true },
  calligraphy: { name: 'Calligraphy', tip: 'flat', spacing: 0.03, pSize: 0.3, angle: -Math.PI / 4, aspect: 0.25 },
  spray:       { name: 'Spray', tip: 'spray', spacing: 0.3, pSize: 1, flow: 1 },
  pixel:       { name: 'Pixel', tip: 'pixel', spacing: 0, pSize: 1 },
};
const ERASER_TYPES = {
  hard:  { name: 'Hard', tip: 'round', spacing: 0.05, pSize: 0.3 },
  soft:  { name: 'Soft', tip: 'soft', spacing: 0.06, pSize: 1, flow: 0.35 },
  pixel: { name: 'Pixel', tip: 'pixel', spacing: 0, pSize: 1 },
};

/* Tip images: white shapes with alpha, coloured per stroke. */
const Tips = {
  raw: {}, colored: new Map(),
  S: 128,
  make(kind, hardness = 0.7) {
    const key = kind + hardness;
    if (this.raw[key]) return this.raw[key];
    const S = this.S, c = createCanvas(S, S), x = c.getContext('2d'), r = S / 2;
    if (kind === 'soft' || kind === 'soft-edge') {
      const g = x.createRadialGradient(r, r, 0, r, r, r);
      if (kind === 'soft') {
        g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.35, 'rgba(255,255,255,.65)');
        g.addColorStop(0.7, 'rgba(255,255,255,.2)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      } else {
        g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(hardness, 'rgba(255,255,255,1)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
      }
      x.fillStyle = g; x.fillRect(0, 0, S, S);
    } else {
      // grain (pencil) / chalk (crayon): noisy discs
      const img = x.createImageData(S, S), d = img.data;
      const blot = new Float32Array(16 * 16).map(() => Math.random());
      for (let y = 0; y < S; y++) for (let X = 0; X < S; X++) {
        const dx = (X + 0.5 - r) / r, dy = (y + 0.5 - r) / r, dist = Math.sqrt(dx * dx + dy * dy);
        let a = 0;
        if (kind === 'grain') {
          if (dist < 1) {
            const edge = dist > 0.8 ? (1 - dist) / 0.2 : 1, n = Math.random();
            a = edge * (n > 0.42 ? 0.55 + 0.45 * n : n * 0.35);
          }
        } else {
          const b = blot[((y >> 3) * 16) + (X >> 3)];
          const rough = 0.82 + 0.18 * b;
          if (dist < rough) a = (Math.random() > 0.3 ? 1 : 0.25) * (0.55 + 0.45 * b);
        }
        const i = (y * S + X) * 4;
        d[i] = d[i + 1] = d[i + 2] = 255; d[i + 3] = a * 255;
      }
      x.putImageData(img, 0, 0);
    }
    return (this.raw[key] = c);
  },
  get(kind, color, hardness) {
    const key = kind + hardness + color;
    let c = this.colored.get(key);
    if (c) return c;
    const raw = this.make(kind, hardness);
    c = createCanvas(raw.width, raw.height);
    const x = c.getContext('2d');
    x.fillStyle = color; x.fillRect(0, 0, c.width, c.height);
    x.globalCompositeOperation = 'destination-in';
    x.drawImage(raw, 0, 0);
    if (this.colored.size > 24) this.colored.clear();
    this.colored.set(key, c);
    return c;
  },
};

class Stroke {
  /* o: { type, size, color, smoothing 0-100, pressure bool, sym 'off'|'v'|'h'|'both', W, H } */
  constructor(ctx, o) {
    this.ctx = ctx; this.o = o; this.t = o.type;
    this.k = 1 - (clamp(o.smoothing || 0, 0, 100) / 100) * 0.9;
    this.bb = [Infinity, Infinity, -Infinity, -Infinity];
    this.pts = []; this.cur = null; this.resid = 0; this.sm = null;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = o.color;
    const tip = this.t.tip;
    this.tip = tip === 'soft' || tip === 'soft-edge' || tip === 'grain' || tip === 'chalk' ? Tips.get(tip, o.color, this.t.hardness) : null;
  }
  /* Pressure 0-1 → how hard the line is drawn. The Apple Pencil reports a normal drawing press as only about 0.2-0.35.
     A normal press (0.45 and up) draws the full size you picked, the size the brush circle shows (Luke: the circle
     was big but the line small); lighter presses taper (0.25 → 0.70, 0.1 → 0.41). */
  pr(p) { return this.o.pressure ? Math.pow(clamp(p.pressure / 0.45, 0.02, 1), 0.6) : 1; }
  /* The size being drawn right now (for the brush circle while drawing). */
  liveSize() { return this.sizeAt(this.sm ? this.sm.pr : 1); }
  sizeAt(pr) { const t = this.t; return Math.max(0.5, this.o.size * (t.pSize + (1 - t.pSize) * pr)); }
  spacing(pr) { return this.t.tip === 'pixel' ? 1 : Math.max(0.5, this.t.spacing * this.sizeAt(pr)); }

  begin(p) {
    const q = { x: p.x, y: p.y, pr: this.pr(p) };
    this.sm = { ...q };
    this.pts = [q]; this.cur = q; this.resid = 0;
    this.dab(q.x, q.y, q.pr);
  }
  add(p) {
    const raw = { x: p.x, y: p.y, pr: this.pr(p) }, sm = this.sm, k = this.k;
    sm.x += (raw.x - sm.x) * k;
    sm.y += (raw.y - sm.y) * k;
    sm.pr += (raw.pr - sm.pr) * Math.min(1, k * 1.5);
    this.push({ x: sm.x, y: sm.y, pr: sm.pr });
  }
  end(p) {
    if (p && this.k < 1) this.push({ x: p.x, y: p.y, pr: this.sm.pr }); // catch up with the pen
    const pts = this.pts;
    if (pts.length >= 2) this.walk(pts[pts.length - 1]);
  }
  /* Pass through p (where two joined lines meet) and carry on smoothing from there, so the join keeps its shape. */
  via(p) {
    const q = { x: p.x, y: p.y, pr: this.pr(p) };
    this.push(q);
    this.sm = { ...q };
  }
  /* Straight line from a to b (shift-click). */
  line(a, b) {
    const pa = { x: a.x, y: a.y, pr: this.pr(a) }, pb = { x: b.x, y: b.y, pr: this.pr(b) };
    this.cur = pa; this.resid = 0; this.dab(pa.x, pa.y, pa.pr);
    this.walk(pb);
    this.pts = [pb]; this.sm = { ...pb };
  }
  /* Exact polyline at full pressure (used by shapes). */
  polyline(pts, closed) {
    if (!pts.length) return;
    const P = (q) => ({ x: q.x, y: q.y, pr: 1 });
    this.cur = P(pts[0]); this.resid = 0;
    this.dab(this.cur.x, this.cur.y, 1);
    for (let i = 1; i < pts.length; i++) this.walk(P(pts[i]));
    if (closed) this.walk(P(pts[0]));
  }

  push(q) {
    const pts = this.pts, last = pts[pts.length - 1];
    if (Math.hypot(q.x - last.x, q.y - last.y) < 0.4) { last.pr = q.pr; return; }
    pts.push(q);
    const n = pts.length;
    if (n === 2) this.walk(mid(pts[0], pts[1]));
    else { const b = pts[n - 2], c = pts[n - 1]; this.quad(b, mid(b, c)); }
    if (pts.length > 3) pts.shift();
  }
  quad(c, e) {
    const s = this.cur;
    const len = Math.hypot(c.x - s.x, c.y - s.y) + Math.hypot(e.x - c.x, e.y - c.y);
    const n = Math.max(1, Math.ceil(len / 2));
    for (let i = 1; i <= n; i++) {
      const t = i / n, u = 1 - t;
      this.walk({
        x: u * u * s.x + 2 * u * t * c.x + t * t * e.x,
        y: u * u * s.y + 2 * u * t * c.y + t * t * e.y,
        pr: u * u * s.pr + 2 * u * t * c.pr + t * t * e.pr,
      });
    }
  }
  /* Place dabs along a straight segment, carrying leftover distance between segments. */
  walk(e) {
    const s = this.cur, dx = e.x - s.x, dy = e.y - s.y, d = Math.hypot(dx, dy);
    let pos = 0, since = this.resid;
    for (;;) {
      const t0 = d ? pos / d : 1;
      const sp = this.spacing(s.pr + (e.pr - s.pr) * t0);
      if (since + (d - pos) < sp) break;
      pos += Math.max(0, sp - since);
      since = 0;
      const t = d ? pos / d : 1;
      this.dab(s.x + dx * t, s.y + dy * t, s.pr + (e.pr - s.pr) * t);
    }
    this.resid = since + (d - pos);
    this.cur = e;
  }
  dab(x, y, pr) {
    const t = this.t, o = this.o;
    const size = this.sizeAt(pr);
    const pa = t.pAlpha || 0;
    const a = (t.flow == null ? 1 : t.flow) * (1 - pa + pa * pr);
    this.stamp(x, y, size, a, false);
    const sym = o.sym;
    if (sym && sym !== 'off') {
      const mx = o.W - x, my = o.H - y;
      if (sym === 'v' || sym === 'both') this.stamp(mx, y, size, a, true);
      if (sym === 'h' || sym === 'both') this.stamp(x, my, size, a, true);
      if (sym === 'both') this.stamp(mx, my, size, a, false);
    }
  }
  stamp(x, y, s, a, mirrored) {
    const ctx = this.ctx, r = s / 2, t = this.t;
    ctx.globalAlpha = a;
    switch (t.tip) {
      case 'round':
        ctx.beginPath(); ctx.arc(x, y, Math.max(r, 0.35), 0, TAU); ctx.fill();
        break;
      case 'pixel': {
        const n = Math.max(1, Math.round(s));
        ctx.fillRect(Math.round(x - n / 2), Math.round(y - n / 2), n, n);
        break;
      }
      case 'flat':
        ctx.beginPath();
        ctx.ellipse(x, y, Math.max(r, 0.5), Math.max(r * t.aspect, 0.5), mirrored ? -t.angle : t.angle, 0, TAU);
        ctx.fill();
        break;
      case 'spray': {
        const n = Math.ceil(4 + s * 0.5), dot = Math.max(1, s / 36);
        for (let i = 0; i < n; i++) {
          const ang = Math.random() * TAU, rr = r * Math.sqrt(Math.random());
          ctx.fillRect(x + Math.cos(ang) * rr, y + Math.sin(ang) * rr, dot, dot);
        }
        break;
      }
      default:
        if (t.rotate) {
          const ang = Math.random() * TAU, c = Math.cos(ang), sn = Math.sin(ang);
          ctx.setTransform(c, sn, -sn, c, x, y);
          ctx.drawImage(this.tip, -r, -r, s, s);
          ctx.setTransform(1, 0, 0, 1, 0, 0);
        } else ctx.drawImage(this.tip, x - r, y - r, s, s);
    }
    const b = this.bb;
    if (x - r < b[0]) b[0] = x - r;
    if (y - r < b[1]) b[1] = y - r;
    if (x + r > b[2]) b[2] = x + r;
    if (y + r > b[3]) b[3] = y + r;
  }
  rect() {
    const b = this.bb;
    if (b[0] === Infinity) return null;
    return { x: b[0] - 3, y: b[1] - 3, w: b[2] - b[0] + 6, h: b[3] - b[1] + 6 };
  }
}
function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, pr: (a.pr + b.pr) / 2 }; }
