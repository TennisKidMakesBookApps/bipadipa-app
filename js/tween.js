'use strict';
/* In-betweens (Luke, 2026-12-07, his "keyframe filler"): the Between button on the right-hand bar.
   Tap it, touch the layers you want on one frame, then touch another frame (two drawings with nothing drawn between them), then pick how many frames go in
   between: the app draws them. Empty frames already between them are used first, new frames are added for the rest
   (the other layers hold their drawing on those). One undo step takes it all back.

   The in-betweens are drawn as moving lines by inbetween.js (Luke, 2026-12-08: the character should move, not fade).
   When a drawing can't be traced that way (shading, texture, scribbles), the picture morph below is used instead.

   How the picture morph makes a frame in between (no strokes are kept, so it works on the pictures):
   1. Each drawing is cut into its separate pieces (joined-up ink). Pieces of the first drawing are matched with
      pieces of the second by place, size and colour; if that doesn't work out, each drawing is one piece.
   2. For each pair: how it moved, turned and grew (centre, spread and main direction of its ink), then how its
      shape changed: every bit of ink is paired with the nearest ink of the other drawing (after the move), and
      those small shifts are smoothed over a mesh.
   3. Both drawings are bent part of the way towards each other on that mesh (MeshDraw) and faded together, so at
      the middle they meet in one shape. Pieces with no partner fade out or in where they are.
   It works best when things move, turn or grow; a big change of shape looks more like a fade. */
const Tween = {
  hint: null, first: null,
  has(layer, i) { return Doc.inkOn(i, layer); },
  /* A drawing layer, or a closed group (all its layers get in-betweens together, each from its own drawings). */
  plain(layer) { return layer && (layer.kind !== 'group' || Doc.plainGroup(layer)) && !layer.rig && !Doc.riggedGroupOf(layer); },

  /* ---------- picking by touch (Luke, 2026-12-10: no list to tick, just touch them) ---------- */
  /* Touch a layer's frame, touch more layers on that same frame if you like (double-tap = not that one), then touch
     another frame: that is the second one. "All layers" takes every layer drawn on the first frame. */
  run(anchor) {
    if (!Doc.p) return;
    if (Timeline.pick) { this.stop(); return; } // tapping Between again cancels
    if (this.working) { UI.toast('Still drawing the last in-betweens'); return; }
    Player.stop();
    if (Selection.floating) Selection.commit();
    if (!this.candidates().length) { UI.toast('There is no drawing layer for in-betweens'); return; }
    this.rows = [];
    this.first = null;
    this.anchor = anchor;
    Timeline.pick = (i, li) => this.picked(i, li);
    this.allBtn = h('button', { onclick: () => this.pickAll() }, 'All layers');
    this.hint = h('div', { class: 'tween-hint' }, h('span', null, ''), this.allBtn, h('button', { onclick: () => this.stop() }, 'Cancel'));
    document.body.append(this.hint);
    this.mark();
    if (anchor && anchor.classList) anchor.classList.add('on');
  },
  /* The rows you can pick: drawing layers and closed groups, as the timeline shows them (not rigged characters). */
  candidates() {
    return Doc.p.layers.filter((l) => this.plain(l) && (Doc.closedRowOf(l) || l) === l && !(l.kind === 'group' && l.open));
  },
  rowsName() { return this.rows.length < 3 ? this.rows.map((l) => l.name).join(' + ') : this.rows.length + ' layers'; },
  isOn(layer, fi) { return !!this.first && this.first.i === fi && this.rows.includes(layer); },
  /* Light up what is picked on the timeline, and say what to touch next. */
  mark() {
    for (const row of Timeline.layerRows || []) for (const [fi, view] of row.cells) view.button.classList.toggle('tw-on', this.isOn(row.layer, fi));
    if (!this.hint) return;
    const i = this.first ? this.first.i : Doc.fi, all = this.candidates().filter((l) => this.has(l, i));
    this.allBtn.disabled = !all.length;
    this.allBtn.textContent = this.first && all.length && all.every((l) => this.rows.includes(l)) ? 'None' : 'All layers';
    this.say(this.first ? `Frame ${i + 1}: ${this.rowsName()}. Touch more layers, or touch the second frame` : 'Between: touch the first frame');
  },
  pickAll() {
    const i = this.first ? this.first.i : Doc.fi, all = this.candidates().filter((l) => this.has(l, i));
    this.rows = this.first && all.every((l) => this.rows.includes(l)) ? [] : all;
    this.first = this.rows.length ? { i } : null;
    this.mark();
  },
  /* Another drawing on this row between frames a and b (the two drawings themselves held longer don't count). */
  between(row, a, b) {
    const F = Doc.p.frames;
    for (let k = a + 1; k < b; k++) for (const x of Doc.layersOf(row)) {
      const c = F[k].cells[x.id];
      if (c !== F[a].cells[x.id] && c !== F[b].cells[x.id] && Doc.hasInk(c)) return true;
    }
    return false;
  },
  /* One tap picks a layer; a double tap on one that is picked takes it off (Luke, 2026-12-11). */
  toggle(i, l) {
    const now = performance.now(), t = this.tapped;
    if (this.rows.includes(l)) {
      if (!t || t.l !== l || now - t.at > 450) { this.tapped = { l, at: now }; return; }
      this.tapped = null;
      this.rows = this.rows.filter((x) => x !== l);
    } else {
      this.tapped = null;
      if (!this.candidates().includes(l)) { this.say('In-betweens work on drawing layers. Touch one of those'); return; }
      if (!this.has(l, i)) { this.say(`${l.name} has nothing drawn on frame ${i + 1}. Touch a frame with a drawing`); return; }
      this.rows = [...this.rows, l];
    }
    this.first = this.rows.length ? { i } : null;
    this.mark();
  },
  touchName(l) { this.toggle(this.first ? this.first.i : Doc.fi, l); },
  say(text) { if (this.hint) this.hint.firstChild.textContent = text; },
  stop() {
    Timeline.pick = null;
    if (this.hint) this.hint.remove();
    this.hint = null; this.first = null; this.rows = [];
    this.mark();
    if (this.anchor && this.anchor.classList) this.anchor.classList.remove('on');
  },
  picked(i, li) {
    const p = Doc.p, l = Doc.closedRowOf(p.layers[li]) || p.layers[li];
    const rows = this.rows = this.rows.filter((x) => p.layers.includes(x));
    if (!rows.length) this.first = null;
    if (!this.first || i === this.first.i) { Doc.go(i, li); this.toggle(i, l); return; }
    // another frame: the second one
    if (!rows.some((x) => this.has(x, i))) { this.say(`Frame ${i + 1} has nothing drawn on ${this.rowsName()}. Touch another frame`); return; }
    Doc.go(i, rows.length === 1 ? p.layers.indexOf(rows[0]) : li);
    const a = Math.min(i, this.first.i), b = Math.max(i, this.first.i);
    let from = a, to = b;
    if (rows.length === 1) {
      // one layer: the drawings' own ends (a drawing can be held over several frames)
      from = Doc.runOf(a, rows[0]).end; to = Doc.runOf(b, rows[0]).start;
    }
    const F = p.frames, ls = rows.flatMap((x) => Doc.layersOf(x));
    if (from >= to || ls.every((x) => F[from].cells[x.id] === F[to].cells[x.id])) { this.say('Those frames show the same drawing. Touch a frame with a different drawing'); return; }
    // nothing may be drawn in between on the layers that are picked (the other layers don't matter): say so, and stop
    // (Luke, 2026-12-11). They stay picked, so one can be taken off or another frame touched.
    const busy = rows.filter((x) => this.between(x, from, to));
    if (busy.length) {
      const names = busy.slice(0, 4).map((x) => x.name).join(', ') + (busy.length > 4 ? ' and ' + (busy.length - 4) + ' more' : '');
      UI.alert('There is a drawing in between', `Pick two frames with nothing drawn between them. In the way: ${names}. You can also double-tap a layer's picked frame to take that layer off.`);
      return;
    }
    this.stop();
    this.askCount(from, to).then((n) => { if (n) this.fill(rows, from, to, n); });
  },
  /* How many frames go between: 1 to 50 (Luke, 2026-12-08), or more when there are more empty frames there already. */
  askCount(from, to) {
    const gap = to - from - 1, min = Math.max(1, gap), max = Math.max(50, gap);
    let n = clamp(gap || 5, min, max);
    const num = h('output', { class: 'tw-num' }, String(n));
    const range = h('input', { type: 'range', class: 'tw-range', min, max, step: 1, value: n, 'aria-label': 'Frames in between' });
    const set = (v) => { n = clamp(Math.round(v), min, max); num.textContent = n; range.value = n; };
    range.addEventListener('input', () => set(+range.value));
    const step = (d, label) => h('button', { class: 'tw-step', 'aria-label': label, onclick: () => set(n + d) }, d < 0 ? '−' : '+');
    const body = h('div', { class: 'tw-pick' },
      h('div', { class: 'tw-row' }, step(-1, 'One less'), num, step(1, 'One more')), range,
      gap ? h('p', { class: 'tw-note' }, `${gap} empty frame${gap > 1 ? 's are' : ' is'} there already; more are added if you pick more.`) : null);
    return new Promise((res) => UI.modal({
      title: `Frames between ${from + 1} and ${to + 1}`, body, cls: 'tw-modal',
      buttons: [{ label: 'Cancel', value: null }, { label: 'Draw them', primary: true, value: 'ok' }],
      onClose: (v) => res(v === 'ok' ? n : null),
    }));
  },
  /* Slow in and out a little at both drawings, like an animator spaces them (half of a full ease). */
  ease(t) { return t - 0.5 * Math.sin(2 * Math.PI * t) / (2 * Math.PI); },

  /* Draw `total` in-betweens of frames a and b on these rows: into the empty frames between them first, then into new
     frames added just before b. No loading screen (Luke, 2026-12-11): the frames are there at once, each with an empty
     drawing that is filled in when it is ready, while you carry on. The undo step holds those same drawings. */
  working: null, // the drawing still going on (a promise)
  fill(rows, a, b, total) {
    if (this.working) { UI.toast('Still drawing the last in-betweens'); return this.working; }
    if (!Array.isArray(rows)) rows = [rows];
    const p = Doc.p, F = p.frames, gap = b - a - 1, add = Math.max(0, total - gap);
    const ts = Array.from({ length: total }, (_, k) => this.ease((k + 1) / (total + 1)));
    const name = rows.length === 1 ? rows[0].name : rows.length + ' layers';
    // a closed group (or several picked layers): each layer from its own two drawings
    const ls = rows.flatMap((r) => Doc.layersOf(r)).filter((l) => F[a].cells[l.id] || F[b].cells[l.id])
      // one drawing held all the way through (a background) just stays held
      .filter((l) => F.slice(a, b + 1).some((f) => f.cells[l.id] !== F[a].cells[l.id]));
    const out = new Map(), todo = []; // layer -> its cells; what still has to be drawn
    for (const l of ls) {
      const A = F[a].cells[l.id], B = F[b].cells[l.id], inkA = Doc.hasInk(A), inkB = Doc.hasInk(B);
      if (inkA && inkB && !this.same(A, B)) {
        const cells = ts.map(() => new Cell());
        out.set(l, cells);
        todo.push({ A: Doc.cloneCell(A), B: Doc.cloneCell(B), cells }); // copies: drawing on these two frames meanwhile is fine
      } else if (inkA && inkB) out.set(l, ts.map(() => Doc.cloneCell(A))); // the same drawing on both just stays
      else { // drawn on only one of them: it shows until half-way (or from half-way)
        const keep = inkA ? A : inkB ? B : null;
        out.set(l, ts.map((t) => (keep && (inkA ? t < 0.5 : t >= 0.5) ? Doc.cloneCell(keep) : null)));
      }
    }
    Doc.change(total > 1 ? 'In-betweens' : 'In-between', () => {
      if (add) {
        const prev = F[b - 1], fresh = Array.from({ length: add }, () => Doc.newFrame());
        // the other layers keep showing what they showed on the frame before (held over the new frames)
        for (const f of fresh) for (const l of p.layers) if (!out.has(l) && prev.cells[l.id]) f.cells[l.id] = prev.cells[l.id];
        F.splice(b, 0, ...fresh);
      }
      F.slice(a + 1, a + 1 + total).forEach((f, k) => {
        for (const [l, cells] of out) { if (cells[k]) f.cells[l.id] = cells[k]; else delete f.cells[l.id]; }
        f.v++;
      });
      Doc.fi = a + 1;
    });
    const frames = p.frames.slice(a + 1, a + 1 + total);
    const job = this.draw(p, todo, frames, ts).then((bad) => {
      if (Doc.p !== p) return;
      if (bad) UI.alert('Could not draw all the in-betweens', bad.message);
      else UI.toast(`Drew ${total} in-between${total > 1 ? 's' : ''} for ${name}. Draw over them to fix any part.`, 3600);
    }).finally(() => { if (this.working === job) this.working = null; });
    this.working = job;
    return job;
  },
  /* Fill the waiting drawings one by one; each shows as soon as it is done. Returns the error if one went wrong. */
  async draw(p, todo, frames, ts) {
    const W = p.width, H = p.height, live = () => Doc.p === p && p.width === W && p.height === H;
    let bad = null;
    await new Promise((r) => setTimeout(r, 60)); // the new frames show first
    for (const { A, B, cells } of todo) {
      const put = (k, cell) => {
        if (!live()) return false;
        const to = cells[k - 1];
        if (cell && cell.canvas && !to.canvas) { // (not when you have started drawing there yourself)
          to.canvas = cell.canvas; to.x = cell.x; to.y = cell.y;
          Doc.touch(to, frames[k - 1]);
        }
        return true;
      };
      try {
        if (!live()) break;
        // drawn as moving lines (inbetween.js); the picture morph only when the drawings can't be traced
        let drawn = null;
        try { drawn = await Inbetween.make(A, B, W, H, ts, put); }
        catch (e) { console.error(e); }
        if (!drawn && live()) await this.make(A, B, W, H, ts, put);
      } catch (e) { console.error(e); bad = e; }
    }
    return bad;
  },
  /* A moment for the screen between two in-betweens; a line being drawn goes first. */
  async breathe() {
    let n = 0;
    do await new Promise((r) => setTimeout(r, Tools.strokeActive ? 40 : 12)); while (Tools.strokeActive && ++n < 100);
  },

  /* Two cells with exactly the same picture in the same place. */
  same(A, B) {
    if (A === B) return true;
    const a = Doc.cloneCell(A), b = Doc.cloneCell(B);
    if (!a || !b || a.x !== b.x || a.y !== b.y || a.canvas.width !== b.canvas.width || a.canvas.height !== b.canvas.height) return false;
    const w = a.canvas.width, h = a.canvas.height;
    return sameImageData(a.canvas.getContext('2d').getImageData(0, 0, w, h), b.canvas.getContext('2d').getImageData(0, 0, w, h));
  },

  /* ---------- making them ---------- */
  /* Cells for each t (0 = drawing A, 1 = drawing B). onStep(k, cell) after each one (false = stop). */
  async make(cellA, cellB, W, H, ts, onStep) {
    const ia = this.read(cellA), ib = this.read(cellB);
    if (!ia || !ib) throw new Error('Both frames need a drawing');
    const diag = Math.hypot(W, H);
    let pa = this.pieces(ia, false), pb = this.pieces(ib, false), pairs = this.match(pa, pb, diag);
    if (!pairs) { pa = this.pieces(ia, true); pb = this.pieces(ib, true); pairs = [[pa.comps[0], pb.comps[0]]]; }
    const usedA = new Set(pairs.map((q) => q[0])), usedB = new Set(pairs.map((q) => q[1]));
    const warps = pairs.map(([ca, cb]) => this.warp(pa, ca, pb, cb));
    const loneA = pa.comps.filter((c) => !usedA.has(c)).map((c) => this.texture(pa, c));
    const loneB = pb.comps.filter((c) => !usedB.has(c)).map((c) => this.texture(pb, c));
    const ca = createCanvas(W, H), cb = createCanvas(W, H), xa = ca.getContext('2d'), xb = cb.getContext('2d');
    const out = [];
    try {
      for (let k = 0; k < ts.length; k++) {
        const t = ts[k];
        for (const w of warps) { this.place(w.A, w.ptsA, w, t, false); this.place(w.B, w.ptsB, w, t, true); }
        xa.clearRect(0, 0, W, H); xb.clearRect(0, 0, W, H);
        if (warps.length) { MeshDraw.render(xa, warps.map((w) => w.A), W, H); MeshDraw.render(xb, warps.map((w) => w.B), W, H); }
        for (const l of loneA) xa.drawImage(l.tex, l.x, l.y);
        for (const l of loneB) xb.drawImage(l.tex, l.x, l.y);
        out.push(this.blend(xa, xb, W, H, t));
        if (onStep && onStep(k + 1, out[k]) === false) break;
        await this.breathe();
      }
    } finally {
      for (const w of warps) { MeshDraw.free(w.A); MeshDraw.free(w.B); }
    }
    return out;
  },
  /* A cell's pixels: { d (RGBA), x, y, w, h } in drawing coordinates. */
  read(cell) {
    if (!Doc.hasInk(cell)) return null;
    let c = cell.canvas, x = cell.x, y = cell.y;
    const b = trimBounds(c);
    const img = c.getContext('2d').getImageData(b.x, b.y, b.w, b.h);
    return { d: img.data, x: x + b.x, y: y + b.y, w: b.w, h: b.h, img };
  },
  /* Cut a drawing into pieces of joined-up ink (or one piece). comps: { id, n, wt, cx, cy, xx, yy, xy, x0, y0, x1, y1, r, g, b }. */
  pieces(im, single) {
    const { d, w, h } = im, N = w * h, lab = new Int32Array(N).fill(-1);
    let top = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > top) top = d[i];
    const thr = clamp(top * 0.3, 4, 24), comps = [];
    const stat = (id) => ({ id, n: 0, wt: 0, sx: 0, sy: 0, sxx: 0, syy: 0, sxy: 0, x0: w, y0: h, x1: -1, y1: -1, r: 0, g: 0, b: 0 });
    const add = (c, i) => {
      const px = i % w, py = (i - px) / w, a = d[i * 4 + 3] / 255;
      c.n++; c.wt += a; c.sx += px * a; c.sy += py * a; c.sxx += px * px * a; c.syy += py * py * a; c.sxy += px * py * a;
      c.r += d[i * 4] * a; c.g += d[i * 4 + 1] * a; c.b += d[i * 4 + 2] * a;
      if (px < c.x0) c.x0 = px; if (px > c.x1) c.x1 = px; if (py < c.y0) c.y0 = py; if (py > c.y1) c.y1 = py;
    };
    if (single) {
      const c = stat(0);
      for (let i = 0; i < N; i++) if (d[i * 4 + 3] > thr) { lab[i] = 0; add(c, i); }
      comps.push(c);
    } else {
      const stack = [];
      for (let s = 0; s < N; s++) {
        if (lab[s] >= 0 || d[s * 4 + 3] <= thr) continue;
        const c = stat(comps.length);
        lab[s] = c.id; stack.push(s);
        while (stack.length) {
          const i = stack.pop(), px = i % w, py = (i - px) / w;
          add(c, i);
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const qx = px + dx, qy = py + dy;
            if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
            const q = qy * w + qx;
            if (lab[q] < 0 && d[q * 4 + 3] > thr) { lab[q] = c.id; stack.push(q); }
          }
        }
        comps.push(c);
      }
    }
    // soft edges (below the threshold) belong to the piece next to them
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < N; i++) {
        if (lab[i] >= 0 || !d[i * 4 + 3]) continue;
        const px = i % w;
        const nb = (px > 0 && lab[i - 1] >= 0) ? lab[i - 1] : (px < w - 1 && lab[i + 1] >= 0) ? lab[i + 1] : (i >= w && lab[i - w] >= 0) ? lab[i - w] : (i + w < N && lab[i + w] >= 0) ? lab[i + w] : -1;
        if (nb >= 0) lab[i] = -2 - nb; // marked this pass, settled below
      }
      for (let i = 0; i < N; i++) if (lab[i] <= -2) lab[i] = -2 - lab[i];
    }
    for (const c of comps) {
      const k = c.wt || 1;
      c.cx = c.sx / k + im.x; c.cy = c.sy / k + im.y;
      const mx = c.sx / k, my = c.sy / k;
      c.xx = c.sxx / k - mx * mx + 1 / 12; c.yy = c.syy / k - my * my + 1 / 12; c.xy = c.sxy / k - mx * my;
      c.r /= k; c.g /= k; c.b /= k;
    }
    // a few specks join the piece nearest to them; too many pieces (hatching, texture): one piece
    const big = comps.filter((c) => c.n >= 8);
    if (!single && (big.length > 40 || !big.length)) return this.pieces(im, true);
    const owner = comps.map((c) => c.id);
    for (const c of comps) {
      if (c.n >= 8) continue;
      let best = null, bd = Infinity;
      for (const o of big) { const dd = Math.hypot(o.cx - c.cx, o.cy - c.cy); if (dd < bd) { bd = dd; best = o; } }
      if (best) owner[c.id] = best.id;
    }
    for (let i = 0; i < N; i++) if (lab[i] >= 0) lab[i] = owner[lab[i]];
    for (const c of comps) if (owner[c.id] !== c.id) { const o = comps[owner[c.id]]; o.x0 = Math.min(o.x0, c.x0); o.y0 = Math.min(o.y0, c.y0); o.x1 = Math.max(o.x1, c.x1); o.y1 = Math.max(o.y1, c.y1); }
    return { im, lab, thr, comps: single ? comps : big };
  },
  /* Pairs of pieces [compA, compB], or null when the pieces don't pair up well (then each drawing is one piece). */
  match(pa, pb, diag) {
    const A = pa.comps, B = pb.comps;
    if (A.length === 1 && B.length === 1) return [[A[0], B[0]]];
    const all = [];
    for (const a of A) for (const b of B) {
      const cost = Math.hypot(a.cx - b.cx, a.cy - b.cy) / diag * 2.5 + 0.6 * Math.abs(Math.log((a.wt + 1) / (b.wt + 1))) +
        0.4 * Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b) / 441;
      all.push({ a, b, cost });
    }
    all.sort((x, y) => x.cost - y.cost);
    const ua = new Set(), ub = new Set(), pairs = [];
    for (const { a, b, cost } of all) { if (cost > 1.2 || ua.has(a) || ub.has(b)) continue; ua.add(a); ub.add(b); pairs.push([a, b]); }
    const tot = A.reduce((s, c) => s + c.wt, 0) + B.reduce((s, c) => s + c.wt, 0);
    const got = pairs.reduce((s, [a, b]) => s + a.wt + b.wt, 0);
    return got / tot >= 0.6 ? pairs : null;
  },
  /* One piece as its own picture: { tex, x, y } (drawing coordinates). */
  texture(pc, c) {
    const { im, lab } = pc, bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
    const tex = createCanvas(bw + 4, bh + 4), tx = tex.getContext('2d'), out = tx.createImageData(bw + 4, bh + 4);
    for (let y = 0; y < bh + 4; y++) for (let x = 0; x < bw + 4; x++) {
      const sx = c.x0 + x - 2, sy = c.y0 + y - 2;
      if (sx < 0 || sy < 0 || sx >= im.w || sy >= im.h) continue;
      const i = sy * im.w + sx;
      if (lab[i] !== c.id) continue;
      const o = (y * (bw + 4) + x) * 4;
      out.data[o] = im.d[i * 4]; out.data[o + 1] = im.d[i * 4 + 1]; out.data[o + 2] = im.d[i * 4 + 2]; out.data[o + 3] = im.d[i * 4 + 3];
    }
    tx.putImageData(out, 0, 0);
    return { tex, x: im.x + c.x0 - 2, y: im.y + c.y0 - 2 };
  },
  /* The ink points of a piece (drawing coordinates), at most about `max`. */
  points(pc, c, max = 2500) {
    const { im, lab, thr } = pc, out = [], step = Math.max(1, Math.ceil(c.n / max));
    let k = 0;
    for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) {
      const i = y * im.w + x;
      if (lab[i] !== c.id || im.d[i * 4 + 3] <= thr) continue;
      if (k++ % step === 0) out.push(x + im.x, y + im.y);
    }
    return out;
  },
  /* A grid of buckets over points [x0, y0, x1, y1...] for nearest-point searches. */
  grid(pts, cell) {
    const m = new Map();
    for (let i = 0; i < pts.length; i += 2) {
      const k = Math.floor(pts[i] / cell) + ',' + Math.floor(pts[i + 1] / cell);
      let l = m.get(k); if (!l) m.set(k, (l = [])); l.push(i);
    }
    return { m, cell, pts };
  },
  nearest(g, x, y, far) {
    const { m, cell, pts } = g, gx = Math.floor(x / cell), gy = Math.floor(y / cell);
    let best = -1, bd = Infinity;
    for (let r = 0; r * cell <= far + cell; r++) {
      for (let j = gy - r; j <= gy + r; j++) for (let i = gx - r; i <= gx + r; i++) {
        if (r && i !== gx - r && i !== gx + r && j !== gy - r && j !== gy + r) continue; // the ring only
        const l = m.get(i + ',' + j);
        if (l) for (const k of l) { const d = (pts[k] - x) ** 2 + (pts[k + 1] - y) ** 2; if (d < bd) { bd = d; best = k; } }
      }
      if (best >= 0 && (r * cell) ** 2 > bd) break;
    }
    return best >= 0 && bd <= far * far ? best : -1;
  },
  /* How piece ca (drawing A) becomes piece cb (drawing B): a move, turn and scale (S), plus smoothed shape changes,
     and a mesh for each picture. All the shape shifts are kept in A's space. */
  warp(pa, ca, pb, cb) {
    const spread = (c) => c.xx + c.yy, axis = (c) => 0.5 * Math.atan2(2 * c.xy, c.xx - c.yy);
    const stretch = (c) => { const tr = c.xx + c.yy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - (c.xx * c.yy - c.xy * c.xy))); return (tr / 2 + disc) / Math.max(1e-3, tr / 2 - disc); };
    const k = clamp(Math.sqrt(spread(cb) / Math.max(1e-3, spread(ca))), 0.3, 3.3);
    let th = 0;
    if (stretch(ca) > 1.8 && stretch(cb) > 1.8) { th = axis(cb) - axis(ca); while (th > Math.PI / 2) th -= Math.PI; while (th <= -Math.PI / 2) th += Math.PI; }
    const w = { cA: [ca.cx, ca.cy], cB: [cb.cx, cb.cy], k, th };
    const co = Math.cos(th), si = Math.sin(th);
    const toA = (x, y) => { const dx = (x - cb.cx) / k, dy = (y - cb.cy) / k; return [ca.cx + co * dx + si * dy, ca.cy - si * dx + co * dy]; };
    // ink of both, in A's space
    const pA = this.points(pa, ca), rawB = this.points(pb, cb), pB = [];
    for (let i = 0; i < rawB.length; i += 2) pB.push(...toA(rawB[i], rawB[i + 1]));
    const size = Math.max(ca.x1 - ca.x0, ca.y1 - ca.y0, (cb.x1 - cb.x0) / k, (cb.y1 - cb.y0) / k, 8);
    const far = size * 0.5, gA = this.grid(pA, Math.max(6, size / 30)), gB = this.grid(pB, Math.max(6, size / 30));
    // little shifts: from A's ink to the nearest B ink and back, both ways, kept as (place, shift) samples
    const sampA = [], sampB = [];
    for (let i = 0; i < pA.length; i += 2) {
      const j = this.nearest(gB, pA[i], pA[i + 1], far); if (j < 0) continue;
      const dx = pB[j] - pA[i], dy = pB[j + 1] - pA[i + 1];
      sampA.push(pA[i], pA[i + 1], dx, dy); sampB.push(pB[j], pB[j + 1], -dx, -dy);
    }
    for (let j = 0; j < pB.length; j += 2) {
      const i = this.nearest(gA, pB[j], pB[j + 1], far); if (i < 0) continue;
      const dx = pA[i] - pB[j], dy = pA[i + 1] - pB[j + 1];
      sampB.push(pB[j], pB[j + 1], dx, dy); sampA.push(pA[i], pA[i + 1], -dx, -dy);
    }
    const sigma = Math.max(6, size * 0.06);
    w.A = this.mesh(this.texture(pa, ca)); w.B = this.mesh(this.texture(pb, cb));
    w.ptsA = this.field(w.A.rest, (x, y) => [x, y], sampA, sigma);
    w.ptsB = this.field(w.B.rest, toA, sampB, sigma);
    return w;
  },
  /* For each mesh vertex: where it is in A's space and its smoothed shift [ux, uy, sx, sy...]. */
  field(rest, toA, samp, sigma) {
    const g = new Map(), cell = sigma * 2;
    for (let i = 0; i < samp.length; i += 4) { const k = Math.floor(samp[i] / cell) + ',' + Math.floor(samp[i + 1] / cell); let l = g.get(k); if (!l) g.set(k, (l = [])); l.push(i); }
    const out = new Float32Array(rest.length * 2), s2 = 2 * sigma * sigma;
    for (let v = 0; v < rest.length; v += 2) {
      const [ux, uy] = toA(rest[v], rest[v + 1]), gx = Math.floor(ux / cell), gy = Math.floor(uy / cell);
      let sw = 0, sx = 0, sy = 0;
      for (let j = gy - 2; j <= gy + 2; j++) for (let i = gx - 2; i <= gx + 2; i++) {
        const l = g.get(i + ',' + j); if (!l) continue;
        for (const q of l) { const d = (samp[q] - ux) ** 2 + (samp[q + 1] - uy) ** 2, wt = Math.exp(-d / s2); sw += wt; sx += samp[q + 2] * wt; sy += samp[q + 3] * wt; }
      }
      out[v * 2] = ux; out[v * 2 + 1] = uy;
      if (sw > 1e-4) { const damp = Math.min(1, sw); out[v * 2 + 2] = sx / sw * damp; out[v * 2 + 3] = sy / sw * damp; }
    }
    return out;
  },
  /* A grid mesh over a piece's picture, in the shape MeshDraw draws. */
  mesh(t) {
    const tw = t.tex.width, th = t.tex.height, step = clamp(Math.round(Math.max(tw, th) / 80), 3, 16);
    const nx = Math.max(1, Math.ceil(tw / step)), ny = Math.max(1, Math.ceil(th / step)), nv = (nx + 1) * (ny + 1);
    const rest = new Float32Array(nv * 2), uv = new Float32Array(nv * 2), idx = [], triInk = [];
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      const v = j * (nx + 1) + i, x = Math.min(tw, i * step), y = Math.min(th, j * step);
      rest[v * 2] = t.x + x; rest[v * 2 + 1] = t.y + y; uv[v * 2] = x / tw; uv[v * 2 + 1] = y / th;
    }
    const a = t.tex.getContext('2d').getImageData(0, 0, tw, th).data;
    const inked = (i, j) => { for (let y = j * step; y < Math.min(th, (j + 1) * step + 1); y++) for (let x = i * step; x < Math.min(tw, (i + 1) * step + 1); x++) if (a[(y * tw + x) * 4 + 3]) return true; return false; };
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const v = j * (nx + 1) + i, ink = inked(i, j);
      idx.push(v, v + 1, v + nx + 1, v + 1, v + nx + 2, v + nx + 1); triInk.push(ink, ink);
    }
    return { tex: t.tex, tw, th, rest, pos: new Float32Array(rest), uv, idx: new Uint16Array(idx), triInk, colors: new Float32Array(nv * 3), wVer: 1 };
  },
  /* Bend a mesh to time t: S_t(u + f*shift), f = t for A's picture, 1 - t for B's (u, shift in A's space). */
  place(mesh, field, w, t, fromB) {
    const f = fromB ? 1 - t : t, kt = Math.pow(w.k, t), a = w.th * t, co = Math.cos(a) * kt, si = Math.sin(a) * kt;
    const cx = w.cA[0] + (w.cB[0] - w.cA[0]) * t, cy = w.cA[1] + (w.cB[1] - w.cA[1]) * t;
    for (let v = 0; v < mesh.pos.length; v += 2) {
      const ux = field[v * 2] + field[v * 2 + 2] * f - w.cA[0], uy = field[v * 2 + 1] + field[v * 2 + 3] * f - w.cA[1];
      mesh.pos[v] = cx + co * ux - si * uy; mesh.pos[v + 1] = cy + si * ux + co * uy;
    }
  },
  /* Fade the two bent pictures together at t, and crop to what is drawn. */
  blend(xa, xb, W, H, t) {
    const A = xa.getImageData(0, 0, W, H).data, B = xb.getImageData(0, 0, W, H).data, out = new ImageData(W, H), o = out.data;
    for (let i = 0; i < o.length; i += 4) {
      const wa = (1 - t) * A[i + 3], wb = t * B[i + 3], al = wa + wb;
      if (al < 1) continue;
      o[i] = (A[i] * wa + B[i] * wb) / al; o[i + 1] = (A[i + 1] * wa + B[i + 1] * wb) / al; o[i + 2] = (A[i + 2] * wa + B[i + 2] * wb) / al;
      o[i + 3] = al;
    }
    const c = createCanvas(W, H);
    c.getContext('2d').putImageData(out, 0, 0);
    const b = trimBounds(c);
    return b ? new Cell(cropCanvas(c, b.x, b.y, b.w, b.h), b.x, b.y) : null;
  },
};
