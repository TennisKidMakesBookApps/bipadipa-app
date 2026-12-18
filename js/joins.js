'use strict';
/* Smooth joins for the brush. When a new line starts or ends on the end of another line (same brush tip and
   colour), the two meet as one smooth line instead of leaving a bump where two round ends overlap:
   - the new line's end eases exactly onto the other end, at the same thickness (pen pressure);
   - if the other line is one of the recent lines (Joins.lines) and is still there as drawn, both are redrawn as ONE
     stroke, and the bend where they meet is smoothed out over both lines at the same thickness, so it looks like it
     was drawn in one go (Luke: "like it was never not joined"). Soft or see-through brushes get no darker spot at the
     join either; one undo step brings back the earlier line as it was;
   - a line that comes back to its own start closes into a smooth loop.
   Only ends that face each other (or meet at a corner) join, so hatching and side-by-side strokes stay apart.
   A tap (a dot) never joins. Setting: Prefs.tool('brush').joins ("Join line ends"). Used by paintTool (tools.js). */
const Joins = {
  ends: [],    // ends of recent lines: { line, at, cell, x, y, pr, dx, dy (pointing out of the line), ink, size }
  /* Recent lines that can be redrawn: { line, cell, frame, layer, look, pts, rect, base (pixels before it), after
     (pixels right after it), bytes }. A line can be taken out again where the pixels still are as it left them. */
  lines: [],
  MAX_ENDS: 120, MAX_BYTES: 96e6,

  on() { return Prefs.tool('brush').joins !== false; },
  /* "Connect ends to lines" (Luke, 2026-12-18): a line that starts or stops just short of ANY line on its layer
     reaches it exactly, so both ends can be perfectly connected. Only a line right in front of the end (within about a
     fingertip, in the direction the line was going) counts; with none there the end stays where it was put. */
  snapOn() { return !!Prefs.tool('brush').snap; },
  /* Where the end of pts (atStart: its start) should reach: the nearest drawn pixel of this cell ahead of it, or null
     (nothing close enough, or it already touches a line). */
  snapTarget(cell, pts, size, dirSpan, atStart) {
    if (!cell || !cell.canvas || pts.length < 2) return null;
    const e = pts[atStart ? 0 : pts.length - 1], o = this.outward(pts, dirSpan, atStart);
    if (!o.dx && !o.dy) return null;
    const R = Math.max(size * 1.2, 20 / Stage.zoom), touch = Math.max(size * 0.35, 1.5);
    const x0 = Math.floor(e.x - R), y0 = Math.floor(e.y - R), n = Math.ceil(2 * R) + 1;
    const cx = x0 - Math.round(cell.x || 0), cy = y0 - Math.round(cell.y || 0);
    const d = cell.canvas.getContext('2d').getImageData(cx, cy, n, n).data;
    let best = null, bestD = Infinity;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      if (d[(j * n + i) * 4 + 3] <= 60) continue;
      const px = x0 + i + 0.5, py = y0 + j + 0.5, vx = px - e.x, vy = py - e.y, dist = Math.hypot(vx, vy);
      if (dist <= touch) return null; // already on a line
      if (dist > R || dist >= bestD) continue;
      if ((vx * o.dx + vy * o.dy) / dist < 0.75) continue; // not ahead of the end (within about 40 degrees)
      best = { x: px, y: py }; bestD = dist;
    }
    return best;
  },
  reset() { this.ends = []; this.lines = []; },
  lineOf(id) { return this.lines.find((r) => r.line === id) || null; },
  keep(r) {
    this.lines.push(r);
    let total = 0;
    for (let i = this.lines.length - 1; i >= 0; i--) { total += this.lines[i].bytes; if (total > this.MAX_BYTES) { this.lines.splice(0, i + 1); break; } }
  },
  forget(r) { const i = this.lines.indexOf(r); if (i >= 0) this.lines.splice(i, 1); },
  /* The line's pixels without it: where the drawing is still exactly as the line left it, the pixels from before it;
     anything drawn or erased there since stays. null when most of the line is gone (undone or erased). */
  without(r, cur) {
    const c = cur.data, a = r.after.data, b = r.base.data, out = new Uint8ClampedArray(c);
    let ink = 0, kept = 0;
    for (let i = 0; i < c.length; i += 4) {
      const mine = a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3];
      const same = c[i] === a[i] && c[i + 1] === a[i + 1] && c[i + 2] === a[i + 2] && c[i + 3] === a[i + 3];
      if (mine) { ink++; if (same) kept++; }
      if (same) { out[i] = b[i]; out[i + 1] = b[i + 1]; out[i + 2] = b[i + 2]; out[i + 3] = b[i + 3]; }
    }
    return ink && kept / ink > 0.85 ? new ImageData(out, cur.width, cur.height) : null;
  },
  /* Smooth the bend at each join (points marked via) over `span` on both sides: positions and pressure. */
  smoothJoins(seq, span) {
    const n = seq.length;
    if (n < 5) return seq;
    const cum = [0];
    for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(seq[i].x - seq[i - 1].x, seq[i].y - seq[i - 1].y));
    const w = new Float32Array(n);
    seq.forEach((q, k) => {
      if (!q.via) return;
      for (let i = 0; i < n; i++) { const d = Math.abs(cum[i] - cum[k]); if (d < span) w[i] = Math.max(w[i], 1 - this.ease(d / span)); }
    });
    let pts = seq.map((q) => ({ ...q }));
    for (let pass = 0; pass < 12; pass++) {
      const nx = pts.map((q) => ({ ...q }));
      for (let i = 1; i < n - 1; i++) {
        if (!w[i]) continue;
        const a = pts[i - 1], b = pts[i + 1], k = 0.5 * w[i];
        nx[i].x += ((a.x + b.x) / 2 - pts[i].x) * k;
        nx[i].y += ((a.y + b.y) / 2 - pts[i].y) * k;
        nx[i].pressure += ((a.pressure + b.pressure) / 2 - pts[i].pressure) * k;
      }
      pts = nx;
    }
    return pts;
  },
  /* Ends join their own kind: same tip and colour. Redrawing two lines as one also needs the same size, opacity... */
  ink(s) { return s.type + '|' + Prefs.d.color; },
  look(s, layer) { return [s.type, s.size, s.opacity, s.smoothing, s.pressure, Prefs.d.color, Prefs.d.symmetry, !!layer.alphaLock].join('|'); },
  reach(a, b = a) { return Math.max(Math.min(a, b) * 1.5, 26 / Stage.zoom); }, // how close to an end counts as on it (about a fingertip)
  ease(t) { return t <= 0 ? 0 : t >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * t); },
  pt(p) { return { x: p.x, y: p.y, pressure: p.pressure == null ? 1 : p.pressure }; },
  len(pts) { let d = 0; for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); return d; },

  /* Is there still drawing at (x, y) in this cell? (Lines get undone or erased.) */
  present(cell, x, y) {
    const c = cell.canvas;
    if (!c) return false;
    const d = c.getContext('2d').getImageData(Math.round(x - cell.x) - 1, Math.round(y - cell.y) - 1, 3, 3).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 60) return true;
    return false;
  },
  /* Unit vector pointing out of the line at its start or end. */
  outward(pts, span, atStart) {
    const n = pts.length, step = atStart ? 1 : -1, e = pts[atStart ? 0 : n - 1];
    let i = atStart ? 0 : n - 1, d = 0;
    while (d < span) {
      const j = i + step;
      if (j < 0 || j >= n) break;
      i = j; d = Math.hypot(e.x - pts[i].x, e.y - pts[i].y);
    }
    return d ? { dx: (e.x - pts[i].x) / d, dy: (e.y - pts[i].y) / d } : { dx: 0, dy: 0 };
  },
  /* The steady pressure near the end of a line (not the dip as the pen lifts or lands). */
  steady(pts, span, atStart) {
    const n = pts.length, step = atStart ? 1 : -1;
    let i = atStart ? 0 : n - 1, d = 0;
    while (d < span) {
      const j = i + step;
      if (j < 0 || j >= n) break;
      d += Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y);
      i = j;
    }
    if (d >= span) return pts[i].pressure;
    let top = 0;
    for (const q of pts) top = Math.max(top, q.pressure);
    return top;
  },
  /* A copy of pts whose last stretch eases to its steady pressure, so a line continued from there has no
     thin waist or fat knot at the join. */
  settle(pts, span) {
    const pr = this.steady(pts, span, false), out = pts.map((q) => ({ ...q }));
    let back = 0;
    for (let j = out.length - 1; j >= 0 && back < span; j--) {
      out[j].pressure += (pr - out[j].pressure) * this.ease(1 - back / span);
      if (j) back += Math.hypot(pts[j].x - pts[j - 1].x, pts[j].y - pts[j - 1].y);
    }
    return { pts: out, pr };
  },
  /* Can this end's line be redrawn together with the new one? A recent line drawn the same way, on this drawing. */
  canMerge(line, e) {
    const L = e && this.lineOf(e.line);
    return !!L && !!line.cell && L.cell === line.cell && L.frame === line.frame && L.layer === line.layer &&
      L.look === line.look && L.pts.length < 20000;
  },
  begin(o, s, p) { return new JoinLine(o, s, p); },
};

/* One brush line being drawn, with joins. Owns its Stroke (it may redraw it from scratch). */
class JoinLine {
  constructor(o, s, p) {
    this.o = o; this.size = s.size;
    this.frame = Doc.frame; this.layer = Doc.layer;
    this.cell = this.frame.cells[this.layer.id] || null;
    this.ink = Joins.ink(s); this.look = Joins.look(s, this.layer);
    this.alpha = Tools.strokeAlpha; this.mode = Tools.strokeMode;
    this.prSpan = Math.max(s.size * 3, 16 / Stage.zoom);   // how long the thickness takes to settle at a join
    this.dirSpan = Math.max(s.size, 10 / Stage.zoom);      // how far to look to see which way a line goes
    this.before = this.after = this.head = this.tail = this.L = this.withL = null;
    const q = Joins.pt(p);
    this.raw = [q]; this.s = 0;
    // Ends near the pen. Which one (if any) to join is decided once the line shows which way it goes.
    this.near = this.candidates(q, null);
    this.decided = !this.near.length && !Joins.snapOn();
    this.stroke = new Stroke(Stage.sx, o);
    this.stroke.begin(q);
    this.shaped = [q];
  }
  candidates(q, skip) {
    const out = [], cell = this.cell;
    if (!cell || !Joins.on()) return out;
    for (const e of Joins.ends.slice().reverse()) { // newest first, so it wins a tie
      if (e.cell !== cell || e.ink !== this.ink || e === skip || (this.L && e.line === this.L.line)) continue;
      const d = Math.hypot(e.x - q.x, e.y - q.y);
      if (d <= Joins.reach(this.size, e.size) && Joins.present(cell, e.x, e.y)) out.push({ e, d });
    }
    return out.sort((a, b) => a.d - b.d);
  }
  /* The pen's point moved onto the join: full shift at the start, easing back to the pen's own path. */
  live(q, s, cap = Infinity) {
    const h = this.head;
    if (!h) return q;
    const w = 1 - Joins.ease(s / Math.min(h.span, cap)), u = Joins.ease(s / Math.min(this.prSpan, cap));
    return { x: q.x + h.ox * w, y: q.y + h.oy * w, pressure: h.pr + (q.pressure - h.pr) * u };
  }
  add(p) {
    const q = Joins.pt(p), prev = this.raw[this.raw.length - 1];
    this.s += Math.hypot(q.x - prev.x, q.y - prev.y);
    this.raw.push(q);
    if (!this.decided && this.s >= this.dirSpan) {
      this.decideStart();
      if (this.head) { this.paint(false); return; }
    }
    const sq = this.live(q, this.s);
    this.shaped.push(sq);
    this.stroke.add(sq);
  }
  /* Join the start onto the nearest end that this line leads away from (not back along it). */
  decideStart() {
    this.decided = true;
    const o = Joins.outward(this.raw, this.dirSpan, true);
    for (const { e } of this.near) {
      if (e.dx * o.dx + e.dy * o.dy >= 0.5) continue; // both point the same way: side by side, not joined
      let x = e.x, y = e.y, pr = e.pr;
      if (Joins.canMerge(this, e) && this.takeL(Joins.lineOf(e.line))) {
        const L = this.L, st = Joins.settle(e.at === 'end' ? L.pts : L.pts.slice().reverse(), this.prSpan);
        this.before = st.pts;
        const j = this.before[this.before.length - 1];
        j.via = true; x = j.x; y = j.y; pr = st.pr;
      }
      const q0 = this.raw[0], ox = x - q0.x, oy = y - q0.y;
      this.head = { e, x, y, pr, ox, oy, span: Math.max(this.size * 3, Math.hypot(ox, oy) * 4, 12 / Stage.zoom) };
      return;
    }
    // no line end to join: reach a line just behind the start (Connect ends to lines)
    const t = Joins.snapOn() && Joins.snapTarget(this.cell, this.raw, this.size, this.dirSpan, true);
    if (t) {
      const q0 = this.raw[0], ox = t.x - q0.x, oy = t.y - q0.y;
      this.head = { e: null, x: t.x, y: t.y, pr: Joins.steady(this.raw, this.prSpan, true), ox, oy, span: Math.max(this.size * 3, Math.hypot(ox, oy) * 4, 12 / Stage.zoom) };
    }
  }
  /* Take a recent line out of the drawing, to redraw it together with this one. false if it isn't there any more. */
  takeL(L) {
    const x = Doc.editCell(this.frame, this.layer).canvas.getContext('2d'), r = L.rect;
    const cur = x.getImageData(r.x, r.y, r.w, r.h), out = Joins.without(L, cur);
    if (!out) return false;
    this.withL = cur;
    x.putImageData(out, r.x, r.y);
    this.L = L;
    return true;
  }
  giveBackL() {
    if (!this.L) return;
    const cell = this.frame.cells[this.layer.id];
    if (cell) Doc.editCell(this.frame, this.layer).canvas.getContext('2d').putImageData(this.withL, this.L.rect.x, this.L.rect.y);
    this.L = this.withL = null;
  }
  finish(p) {
    const last = this.raw[this.raw.length - 1];
    if (Math.hypot(p.x - last.x, p.y - last.y) > 0.05) this.add({ x: p.x, y: p.y, pressure: last.pressure });
    if (this.s * Stage.zoom < 4) { // a dot: leave it exactly where it was put
      if (this.head) { this.giveBackL(); this.before = this.head = null; this.paint(true); }
      else this.stroke.end(this.shaped[this.shaped.length - 1]);
      return;
    }
    let repaint = false;
    if (!this.decided) { this.decideStart(); repaint = !!this.head; }
    // Join the end onto a nearby end it runs into, or onto this line's own start (closing a loop).
    const end = this.raw[this.raw.length - 1], o = Joins.outward(this.raw, this.dirSpan, false);
    let best = null, bestD = Infinity;
    for (const { e, d } of this.candidates(end, this.head && this.head.e)) {
      if (e.dx * o.dx + e.dy * o.dy < 0.5) { best = e; bestD = d; break; }
    }
    const chain = this.before || this.raw, start = this.before ? this.before[0] : this.head || this.raw[0];
    const length = this.s + (this.before ? Joins.len(this.before) : 0);
    const reach = Joins.reach(this.size), dSelf = Math.hypot(start.x - end.x, start.y - end.y);
    if (Joins.on() && dSelf <= reach && dSelf < bestD && length > 4 * reach) {
      const so = Joins.outward(chain, this.dirSpan, true);
      if (so.dx * o.dx + so.dy * o.dy < 0.5) {
        best = { self: true, x: start.x, y: start.y, pr: this.before ? Joins.steady(this.before, this.prSpan, true) : this.head ? this.head.pr : Joins.steady(this.raw, this.prSpan, true) };
      }
    }
    if (best) {
      let x = best.x, y = best.y, pr = best.pr;
      if (!best.self && !this.L && Joins.canMerge(this, best) && this.takeL(Joins.lineOf(best.line))) {
        // Runs into a recent line: redraw them together, the earlier one after this one.
        const L = this.L, toward = best.at === 'start' ? L.pts.slice().reverse() : L.pts;
        const st = Joins.settle(toward, this.prSpan);
        this.after = st.pts.reverse();
        this.after[0].via = true; x = this.after[0].x; y = this.after[0].y; pr = st.pr;
      }
      this.tail = { x, y, pr };
      repaint = true;
    } else if (Joins.snapOn()) { // no line end to join: reach a line just ahead of the end (Connect ends to lines)
      const t = Joins.snapTarget(this.cell, this.raw, this.size, this.dirSpan, false);
      if (t) { this.tail = { x: t.x, y: t.y, pr: Joins.steady(this.raw, this.prSpan, false) }; repaint = true; }
    }
    if (repaint) this.paint(true);
    else this.stroke.end(this.shaped[this.shaped.length - 1]);
  }
  /* The pen's points moved onto the join points at both ends (each end eases over at most half the line). */
  shapeAll() {
    const r = this.raw, n = r.length, cum = [0];
    for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(r[i].x - r[i - 1].x, r[i].y - r[i - 1].y));
    const S = cum[n - 1], h = this.head, t = this.tail, cap = h && t ? S / 2 : Infinity;
    const out = r.map((q, i) => (h ? this.live(q, cum[i], cap) : { ...q }));
    if (t && S > 0) {
      const e = out[n - 1], ox = t.x - e.x, oy = t.y - e.y;
      const span = Math.min(Math.max(this.size * 3, Math.hypot(ox, oy) * 4, 12 / Stage.zoom), cap), prs = Math.min(this.prSpan, cap);
      out.forEach((q, i) => {
        const d = S - cum[i], w = 1 - Joins.ease(d / span);
        q.x += ox * w; q.y += oy * w;
        q.pressure = t.pr + (q.pressure - t.pr) * Joins.ease(d / prs);
      });
    }
    return out;
  }
  sequence(final) { return (this.before || []).concat(this.shaped, final && this.after ? this.after : []); }
  /* Redraw the whole line (with the one it continues) from scratch into the stroke canvas. */
  paint(final) {
    const sx = Stage.sx;
    sx.setTransform(1, 0, 0, 1, 0, 0); sx.globalAlpha = 1; sx.globalCompositeOperation = 'source-over';
    sx.clearRect(0, 0, Stage.stroke.width, Stage.stroke.height);
    const st = this.stroke = new Stroke(sx, this.o);
    this.shaped = this.shapeAll();
    // the two lines become one: the bend where they meet is smoothed over both, at an even thickness
    const seq = Joins.smoothJoins(this.sequence(final), Math.max(this.size * 4, this.prSpan, 30 / Stage.zoom));
    st.begin(seq[0]);
    for (let i = 1; i < seq.length; i++) st.add(seq[i]);
    if (final) st.end(seq[seq.length - 1]);
  }
  cancel() { this.giveBackL(); }
  /* Merge the stroke into the layer as one undo step. If an earlier line was redrawn with this one, the undo
     brings that line back exactly as it was. */
  commit(label) {
    const p = Doc.p, rect = rectClip(rectUnion(this.stroke.rect(), this.L && this.L.rect), p.width, p.height);
    if (!rect) { this.giveBackL(); return; }
    const cell = Doc.editCell(this.frame, this.layer), x = cell.canvas.getContext('2d'), { x: rx, y: ry, w, h: hh } = rect;
    const base = x.getImageData(rx, ry, w, hh); // the layer without this line (and without the line it continues)
    let before = base;
    if (this.L) {
      x.putImageData(this.withL, this.L.rect.x, this.L.rect.y);
      before = x.getImageData(rx, ry, w, hh);
      x.putImageData(base, rx, ry);
    }
    x.save();
    x.globalAlpha = this.alpha; x.globalCompositeOperation = this.mode;
    x.drawImage(Stage.stroke, rx, ry, w, hh, rx, ry, w, hh);
    x.restore();
    const after = x.getImageData(rx, ry, w, hh);
    pushPatch(label, this.frame, this.layer, cell, rect, before, after);
    Doc.touch(cell, this.frame);
    ColorPicker.addRecent(Prefs.d.color);
    this.remember(cell, rect, base, after);
  }
  remember(cell, rect, base, after) {
    const seq = Joins.smoothJoins(this.sequence(true), Math.max(this.size * 4, this.prSpan, 30 / Stage.zoom)).map((q) => ({ x: q.x, y: q.y, pressure: q.pressure }));
    const id = uid(); // the ends of a line redrawn into this one stay listed: an undo brings that line back
    const end = (atStart) => {
      const q = seq[atStart ? 0 : seq.length - 1], o = Joins.outward(seq, this.dirSpan, atStart);
      return { line: id, at: atStart ? 'start' : 'end', cell, x: q.x, y: q.y, pr: Joins.steady(seq, this.prSpan, atStart),
        dx: o.dx, dy: o.dy, ink: this.ink, size: this.size };
    };
    Joins.ends.push(end(true), end(false));
    if (Joins.ends.length > Joins.MAX_ENDS) Joins.ends.splice(0, Joins.ends.length - Joins.MAX_ENDS);
    if (this.L) Joins.forget(this.L); // it is part of this line now
    Joins.keep({ line: id, cell, frame: this.frame, layer: this.layer, look: this.look, pts: seq, rect, base, after, bytes: 8 * rect.w * rect.h });
    this.L = this.withL = null;
  }
}
