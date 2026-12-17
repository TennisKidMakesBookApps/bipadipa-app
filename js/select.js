'use strict';
/* Floating selection: lifted (or pasted / typed / imported) pixels you can move, scale, rotate and flip
   before dropping them back onto the layer. Used by the lasso, text and import tools.
   f.parts = [{ layer, cell, backup, canvas, link }], bottom layer first: one per layer it was lifted from. On a closed
   group (Luke, 2026-12-08) the lasso lifts every layer inside it at once, and they all move together, each staying
   on its own layer. f.layer / f.cell / f.backup / f.canvas are the top part's. */
const Selection = {
  f: null, clip: null, clipStale: false, drag: null,
  get floating() { return this.f; },

  /* ---------- making a selection ---------- */
  fromPath(pts) {
    if (pts.length < 3) return false;
    const p = Doc.p, m = createCanvas(p.width, p.height), x = m.getContext('2d');
    x.fillStyle = '#fff';
    x.beginPath(); x.moveTo(pts[0].x, pts[0].y);
    for (const q of pts) x.lineTo(q.x, q.y);
    x.closePath(); x.fill();
    const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
    const bx = Math.floor(Math.min(...xs)) - 1, by = Math.floor(Math.min(...ys)) - 1;
    return this.liftMask(m, { x: bx, y: by, w: Math.ceil(Math.max(...xs)) + 2 - bx, h: Math.ceil(Math.max(...ys)) + 2 - by });
  },
  fromRect(a, b) {
    const p = Doc.p, r = rectClip({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }, p.width, p.height);
    if (!r || r.w < 2 || r.h < 2) return false;
    const m = createCanvas(p.width, p.height), x = m.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(r.x, r.y, r.w, r.h);
    return this.liftMask(m, r);
  },
  fromWand(pt) {
    const p = Doc.p, W = p.width, H = p.height, X = Math.floor(pt.x), Y = Math.floor(pt.y);
    if (X < 0 || Y < 0 || X >= W || Y >= H) return false;
    const g = Doc.closedRowOf(Doc.layer);
    const c = createCanvas(W, H), cx = c.getContext('2d', { willReadFrequently: true });
    if (g) Render.drawLayers(cx, Doc.frame, null, g); // a closed group: what you see of all of it
    else Render.drawCell(cx, Doc.shownCell(Doc.frame, Doc.layer));
    const res = Fill.region(cx.getImageData(0, 0, W, H).data, W, H, X, Y, Prefs.tool('select').tolerance, 0, 0);
    if (!res) return false;
    const { bbox, mask } = res, img = new ImageData(bbox.w, bbox.h), d = img.data;
    for (let y = 0; y < bbox.h; y++) for (let x = 0; x < bbox.w; x++) {
      if (mask[(bbox.y + y) * W + bbox.x + x]) { const j = (y * bbox.w + x) * 4; d[j] = d[j + 1] = d[j + 2] = d[j + 3] = 255; }
    }
    const m = createCanvas(W, H);
    m.getContext('2d').putImageData(img, bbox.x, bbox.y);
    return this.liftMask(m, bbox);
  },
  all() {
    if (!Tools.canDraw()) return false;
    if (Tools.id !== 'select') Tools.set('select');
    this.commit();
    const p = Doc.p, m = createCanvas(p.width, p.height), x = m.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, p.width, p.height);
    return this.liftMask(m, { x: 0, y: 0, w: p.width, h: p.height }, true);
  },
  /* Cut the masked pixels out of the current cell into a floating selection. */
  liftMask(mask, bb, tight = false) {
    const p = Doc.p, r = rectClip(bb, p.width, p.height);
    if (!r || !Tools.canDraw()) return false;
    const mx = mask.getContext('2d'), md = mx.getImageData(r.x, r.y, r.w, r.h), a = md.data;
    let any = false;
    for (let i = 3; i < a.length; i += 4) {
      const on = a[i] >= 128;
      a[i - 3] = a[i - 2] = a[i - 1] = 255; a[i] = on ? 255 : 0;
      if (on) any = true;
    }
    if (!any) return false;
    mx.putImageData(md, r.x, r.y);
    const frame = Doc.frame, g = Doc.closedRowOf(Doc.layer);
    const layers = g ? Doc.partsOf(g).filter((l) => this.movable(l)) : [Doc.layer];
    const parts = [];
    for (const layer of layers) {
      if (g && !Doc.hasInk(frame.cells[layer.id])) continue;
      const fc = createCanvas(r.w, r.h), fx = fc.getContext('2d');
      const src = g ? frame.cells[layer.id] : Doc.shownCell(frame, layer); // a character part may show a held drawing
      if (src && src.canvas) fx.drawImage(src.canvas, src.x - r.x, src.y - r.y);
      fx.globalCompositeOperation = 'destination-in';
      fx.drawImage(mask, -r.x, -r.y);
      if (g && !trimBounds(fc)) continue; // nothing of this layer inside the loop: it stays as it is
      parts.push({ layer, canvas: fc });
    }
    if (!parts.length) { if (tight) UI.toast(g ? 'Nothing is drawn in this group here yet' : 'Nothing is drawn on this layer yet'); return false; }
    let fm = cropCanvas(mask, r.x, r.y, r.w, r.h), rr = r;
    if (tight) {
      let b = null;
      for (const pt of parts) b = rectUnion(b, trimBounds(pt.canvas));
      if (!b) { UI.toast('Nothing is drawn on this layer yet'); return false; }
      for (const pt of parts) pt.canvas = cropCanvas(pt.canvas, b.x, b.y, b.w, b.h);
      fm = cropCanvas(fm, b.x, b.y, b.w, b.h);
      rr = { x: r.x + b.x, y: r.y + b.y, w: b.w, h: b.h };
    }
    for (const pt of parts) {
      pt.cell = Doc.editCell(frame, pt.layer);
      pt.backup = copyCanvas(pt.cell.canvas);
      const cx = pt.cell.canvas.getContext('2d');
      cx.globalCompositeOperation = 'destination-out';
      cx.drawImage(mask, 0, 0);
      cx.globalCompositeOperation = 'source-over';
    }
    this.f = this.make({ parts, mask: fm, w: rr.w, h: rr.h, cx: rr.x + rr.w / 2, cy: rr.y + rr.h / 2, sx: 1, sy: 1, rot: 0, frame, src: rr, label: 'Move selection' });
    if (Prefs.tool('select').connect) this.linkAll(this.f);
    this.changed();
    return true;
  },
  /* A layer of a closed group the lasso may move: shown (with its groups) and not locked. */
  movable(l) { return l.visible && !l.locked && Doc.ancestors(l).every((a) => a.visible); },
  /* Finish a selection record: the top part's fields on f itself (other code reads f.canvas, f.layer...). */
  make(f) {
    const top = f.parts[f.parts.length - 1];
    return Object.assign(f, { canvas: top.canvas, layer: top.layer, cell: top.cell, backup: top.backup });
  },
  multi(f = this.f) { return !!f && f.parts.length > 1; },
  /* All the parts drawn into one picture (the selection's size). */
  flat(f) {
    if (f.parts.length === 1) return copyCanvas(f.canvas);
    const c = createCanvas(f.w, f.h), x = c.getContext('2d');
    for (const pt of f.parts) x.drawImage(pt.canvas, 0, 0);
    return c;
  },
  /* Put any canvas onto the current layer as a floating selection (paste, text, imported image).
     t.parts = [{ layer, canvas }] (all the same size, bottom first): put each on its own layer (a closed group's). */
  place(canvas, cx, cy, t = {}) {
    this.commit();
    if (!Tools.canDraw()) return false;
    const frame = Doc.frame, list = t.parts || [{ layer: Doc.layer, canvas }];
    const parts = list.map(({ layer, canvas: c }) => { const cell = Doc.editCell(frame, layer); return { layer, canvas: c, cell, backup: copyCanvas(cell.canvas) }; });
    this.f = this.make({
      parts, mask: t.mask || null, w: canvas.width, h: canvas.height, cx, cy, sx: t.sx || 1, sy: t.sy || 1, rot: t.rot || 0,
      frame, src: null, label: t.label || 'Paste',
    });
    this.changed();
    return true;
  },

  /* ---------- finishing ---------- */
  commit() {
    const f = this.f;
    if (!f) return;
    this.f = null; this.drag = null;
    const p = Doc.p, list = [];
    for (const pt of f.parts) {
      Doc.activate(pt.cell);
      const x = pt.cell.canvas.getContext('2d');
      let joined = null;
      if (!f.deleted && pt.link) joined = this.drawJoins(x, f, pt.link); // the new lines that keep lines connected
      if (!f.deleted) this.drawTo(x, f, pt.canvas);
      const r = rectClip(rectUnion(rectUnion(f.deleted ? null : this.bounds(f), f.src), joined), p.width, p.height);
      if (r) {
        const before = pt.backup.getContext('2d').getImageData(r.x, r.y, r.w, r.h);
        const after = x.getImageData(r.x, r.y, r.w, r.h);
        if (!sameImageData(before, after)) list.push({ layer: pt.layer, cell: pt.cell, r, before, after });
      }
      Doc.touch(pt.cell, f.frame);
    }
    if (list.length) pushPatches(f.label, f.frame, list); // one undo step for all of it
    this.changed();
  },
  cancel() {
    const f = this.f;
    if (!f) return;
    this.f = null; this.drag = null;
    for (const pt of f.parts) {
      Doc.activate(pt.cell);
      const x = pt.cell.canvas.getContext('2d');
      x.save(); x.globalCompositeOperation = 'copy'; x.drawImage(pt.backup, 0, 0); x.restore();
      Doc.touch(pt.cell, f.frame);
    }
    this.changed();
  },
  changed() {
    Bus.emit('selection');
    Stage.dirty();
  },

  /* ---------- actions ---------- */
  copy() {
    const f = this.f;
    if (!f) { UI.toast('Select something first'); return; }
    if (!f.parts.some((pt) => trimBounds(pt.canvas))) { UI.toast('Nothing is drawn inside the lasso'); return; }
    this.clip = { canvas: this.flat(f), mask: f.mask && copyCanvas(f.mask), cx: f.cx, cy: f.cy, sx: f.sx, sy: f.sy, rot: f.rot,
      parts: this.multi(f) ? f.parts.map((pt) => ({ layerId: pt.layer.id, canvas: copyCanvas(pt.canvas) })) : null };
    this.clipStale = false;
    Doc.clip = { kind: 'selection', sel: this.clip }; // the Paste buttons at the top paste it too
    UI.toast('Copied what you lassoed');
    Bus.emit('clipboard');
  },
  cut() { if (!this.f) return; this.copy(); this.remove('Cut'); },
  remove(label = 'Delete selection') { if (!this.f) return; this.f.deleted = true; this.f.label = label; this.commit(); },
  paste(c = this.clip) {
    if (!c) { UI.toast('Nothing copied yet'); return; }
    if (Tools.id !== 'select') Tools.set('select');
    this.place(copyCanvas(c.canvas), c.cx, c.cy, { ...c, mask: c.mask && copyCanvas(c.mask), label: 'Paste', parts: this.partsHere(c.parts) });
  },
  /* Copied group parts go back onto their own layers when you are on that closed group; otherwise null (one picture). */
  partsHere(list) {
    if (Selection.f) this.commit();
    const g = list && Doc.closedRowOf(Doc.layer);
    if (!g) return null;
    const out = list.map((q) => ({ layer: Doc.partsOf(g).find((l) => l.id === q.layerId && this.movable(l)), canvas: copyCanvas(q.canvas) }));
    return out.every((q) => q.layer) ? out : null;
  },
  stamp() {
    const f = this.f;
    if (!f) return;
    const parts = this.multi(f) ? f.parts.map((pt) => ({ layer: pt.layer, canvas: copyCanvas(pt.canvas) })) : null;
    const k = { canvas: copyCanvas(f.canvas), mask: f.mask && copyCanvas(f.mask), sx: f.sx, sy: f.sy, rot: f.rot, label: 'Duplicate', parts };
    const cx = f.cx + 20, cy = f.cy + 20;
    this.commit();
    this.place(k.canvas, cx, cy, k);
  },
  /* A mirror image, pixel for pixel the same size and in the same place: mirrored around the middle of what is drawn,
     not of the lasso's loop (a loose loop would make it jump), and across the screen even when it has been turned. */
  flip(axis) {
    const f = this.f;
    if (!f) return;
    let b = null;
    for (const pt of f.parts) b = rectUnion(b, trimBounds(pt.canvas));
    const ox = b ? (b.x + b.w / 2 - f.w / 2) * f.sx : 0, oy = b ? (b.y + b.h / 2 - f.h / 2) * f.sy : 0;
    const c = Math.cos(f.rot), s = Math.sin(f.rot);
    if (axis === 'h') { f.cx += 2 * (ox * c - oy * s); f.sx *= -1; } else { f.cy += 2 * (ox * s + oy * c); f.sy *= -1; }
    f.rot = -f.rot || 0;
    Stage.dirty();
  },
  /* The Flip button (Luke, 2026-12-16): in the middle bar (beside Play) and the Painting bar, only while something is lassoed. */
  flipButton(cls) {
    const b = h('button', { class: cls + ' sel-flip hidden', title: 'Flip left–right (same size, same place)', 'aria-label': 'Flip left–right', onclick: () => this.flip('h') }, icon('flip-h'), h('span', null, 'Flip'));
    Bus.on('selection', () => b.classList.toggle('hidden', !this.f));
    return b;
  },
  rotate90() { if (!this.f) return; this.f.rot += Math.PI / 2; Stage.dirty(); },
  nudge(dx, dy) { if (!this.f) return; this.f.cx += dx; this.f.cy += dy; Stage.dirty(); },
  fillArea() {
    const f = this.f;
    if (!f) return;
    const x = f.canvas.getContext('2d'), color = Prefs.d.color;
    if (f.mask) {
      const t = copyCanvas(f.mask), tx = t.getContext('2d');
      tx.globalCompositeOperation = 'source-in'; tx.fillStyle = color; tx.fillRect(0, 0, t.width, t.height);
      x.drawImage(t, 0, 0);
    } else { x.fillStyle = color; x.fillRect(0, 0, f.w, f.h); }
    Stage.dirty();
  },
  recolor() {
    const f = this.f;
    if (!f) return;
    for (const pt of f.parts) {
      const x = pt.canvas.getContext('2d');
      x.save(); x.globalCompositeOperation = 'source-in'; x.fillStyle = Prefs.d.color; x.fillRect(0, 0, f.w, f.h); x.restore();
    }
    Stage.dirty();
  },

  /* ---------- geometry ---------- */
  /* ---------- connected moves ----------
     "Keep lines connected": the drawing outside the selection stays exactly as it is. Where a line ran across the
     lasso's edge, a new piece of line (same colour and thickness) joins the part left behind to the part that moved,
     so lines stay connected. link() finds those crossings once; joins() draws the joining lines for where the
     selection is now. On a closed group each layer gets its own joining lines (linkAll). */
  linkAll(f) {
    for (const pt of f.parts) if (!pt.link) { const q = { src: f.src, mask: f.mask, backup: pt.backup }; this.link(q); pt.link = q.link || null; }
  },
  link(f) {
    if (!f || !f.src || f.link) return;
    const p = Doc.p, s = f.src, PAD = 40;
    const R = rectClip({ x: s.x - PAD, y: s.y - PAD, w: s.w + 2 * PAD, h: s.h + 2 * PAD }, p.width, p.height);
    if (!R) return;
    const W = R.w, H = R.h, src = f.backup.getContext('2d', { willReadFrequently: true }).getImageData(R.x, R.y, W, H).data;
    const md = f.mask.getContext('2d').getImageData(0, 0, f.mask.width, f.mask.height).data, MW = f.mask.width, MH = f.mask.height;
    const inside = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const mx = R.x + x - s.x, my = R.y + y - s.y;
      if (mx >= 0 && my >= 0 && mx < MW && my < MH && md[(my * MW + mx) * 4 + 3] >= 128) inside[y * W + x] = 1;
    }
    const A = (i) => src[i * 4 + 3];
    // how far each inked pixel is from the edge of its line (chamfer distance): gives the line's thickness
    const dt = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) dt[i] = A(i) >= 128 ? 1e6 : 0;
    const D = 1.4142;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x; if (!dt[i]) continue;
      let v = dt[i];
      v = Math.min(v, x > 0 ? dt[i - 1] + 1 : 1, y > 0 ? dt[i - W] + 1 : 1);
      if (y > 0) { v = Math.min(v, x > 0 ? dt[i - W - 1] + D : 1, x < W - 1 ? dt[i - W + 1] + D : 1); }
      dt[i] = v;
    }
    for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
      const i = y * W + x; if (!dt[i]) continue;
      let v = dt[i];
      v = Math.min(v, x < W - 1 ? dt[i + 1] + 1 : 1, y < H - 1 ? dt[i + W] + 1 : 1);
      if (y < H - 1) { v = Math.min(v, x < W - 1 ? dt[i + W + 1] + D : 1, x > 0 ? dt[i + W - 1] + D : 1); }
      dt[i] = v;
    }
    // crossings: inked pixels just inside the edge with ink just outside it too
    const cross = new Uint8Array(W * H), list = [];
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (!inside[i] || A(i) < 100) continue;
      let out = false;
      for (const o of [-1, 1, -W, W, -W - 1, -W + 1, W - 1, W + 1]) if (!inside[i + o] && A(i + o) >= 100) { out = true; break; }
      if (out) { cross[i] = 1; list.push(i); }
    }
    const joins = [], seen = new Uint8Array(W * H);
    for (const start of list) {
      if (seen[start]) continue;
      const comp = [], stack = [start]; seen[start] = 1;
      while (stack.length) {
        const i = stack.pop(); comp.push(i);
        for (const o of [-1, 1, -W, W, -W - 1, -W + 1, W - 1, W + 1]) { const j = i + o; if (j >= 0 && j < W * H && cross[j] && !seen[j]) { seen[j] = 1; stack.push(j); } }
      }
      let cx = 0, cy = 0, th = 0;
      for (const i of comp) { cx += i % W; cy += (i / W) | 0; th = Math.max(th, dt[i]); }
      cx /= comp.length; cy /= comp.length;
      const w = Math.max(1, 2 * th);
      if (w > 70 || comp.length > 6 * w + 12) continue; // a filled area, or a line running along the edge: leave it
      // which way the line goes on each side, its colour and how see-through it is
      const r = Math.max(4, w) + 6;
      let ox = 0, oy = 0, on = 0, ix = 0, iy = 0, inn = 0, R_ = 0, G = 0, B = 0, Wt = 0, top = 0;
      for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(H - 1, Math.ceil(cy + r)); y++) for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(W - 1, Math.ceil(cx + r)); x++) {
        const i = y * W + x, a = A(i), d2 = (x - cx) ** 2 + (y - cy) ** 2;
        if (a < 128 || d2 > r * r) continue;
        if (inside[i]) { ix += x; iy += y; inn++; } else { ox += x; oy += y; on++; }
        if (d2 <= (w / 2 + 2) ** 2) { const k = i * 4; R_ += src[k] * a; G += src[k + 1] * a; B += src[k + 2] * a; Wt += a; top = Math.max(top, a); }
      }
      if (on < 2 || inn < 2 || !Wt) continue;
      const dOut = norm(cx - ox / on, cy - oy / on), dIn = norm(ix / inn - cx, iy / inn - cy);
      if (!dOut || !dIn) continue;
      joins.push({ x: R.x + cx + 0.5, y: R.y + cy + 0.5, w: w + 0.6, dOut, dIn, color: `rgb(${Math.round(R_ / Wt)},${Math.round(G / Wt)},${Math.round(B / Wt)})`, alpha: top / 255 });
    }
    function norm(x, y) { const L = Math.hypot(x, y); return L > 1e-6 ? { x: x / L, y: y / L } : null; }
    f.link = { joins };
  },
  /* Where a point of the original selection is now. */
  movedPoint(f, x, y) {
    const s = f.src, c = Math.cos(f.rot), sn = Math.sin(f.rot), lx = (x - s.x - s.w / 2) * f.sx, ly = (y - s.y - s.h / 2) * f.sy;
    return { x: f.cx + lx * c - ly * sn, y: f.cy + lx * sn + ly * c };
  },
  /* Draw the joining lines for the selection's current place into ctx (drawing coordinates). Returns the area. */
  drawJoins(ctx, f, L) {
    if (!L || !L.joins.length) return null;
    const c = Math.cos(f.rot), sn = Math.sin(f.rot), k = Math.sqrt(Math.abs(f.sx * f.sy));
    let area = null;
    for (const j of L.joins) {
      const E = this.movedPoint(f, j.x, j.y), dist = Math.hypot(E.x - j.x, E.y - j.y);
      if (dist < 0.75) continue;
      // the moved part leaves its edge in its own (turned, flipped) direction
      const vx = j.dIn.x * f.sx, vy = j.dIn.y * f.sy, bx0 = vx * c - vy * sn, by0 = vx * sn + vy * c, bl = Math.hypot(bx0, by0) || 1;
      const bx = bx0 / bl, by = by0 / bl, h = Math.min(dist * 0.4, 3 * j.w + 30);
      const P = [j, { x: j.x + j.dOut.x * h, y: j.y + j.dOut.y * h }, { x: E.x - bx * h, y: E.y - by * h }, E];
      const n = Math.max(8, Math.ceil(dist / 2)), pts = [];
      for (let i = 0; i <= n; i++) {
        const t = i / n, u = 1 - t;
        pts.push({ x: u * u * u * P[0].x + 3 * u * u * t * P[1].x + 3 * u * t * t * P[2].x + t * t * t * P[3].x,
          y: u * u * u * P[0].y + 3 * u * u * t * P[1].y + 3 * u * t * t * P[2].y + t * t * t * P[3].y, w: j.w * (u + t * k) });
      }
      const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y), pad = Math.max(j.w, j.w * k) / 2 + 2;
      const r = { x: Math.floor(Math.min(...xs) - pad), y: Math.floor(Math.min(...ys) - pad) };
      r.w = Math.ceil(Math.max(...xs) + pad) - r.x; r.h = Math.ceil(Math.max(...ys) + pad) - r.y;
      // drawn solid on its own, then put down at the line's see-through-ness (no darker overlaps inside it)
      const t = createCanvas(Math.max(1, r.w), Math.max(1, r.h)), tx = t.getContext('2d');
      tx.translate(-r.x, -r.y); tx.strokeStyle = j.color; tx.fillStyle = j.color; tx.lineCap = tx.lineJoin = 'round';
      for (let i = 1; i < pts.length; i++) {
        tx.lineWidth = (pts[i - 1].w + pts[i].w) / 2;
        tx.beginPath(); tx.moveTo(pts[i - 1].x, pts[i - 1].y); tx.lineTo(pts[i].x, pts[i].y); tx.stroke();
      }
      ctx.save(); ctx.globalAlpha = j.alpha; ctx.drawImage(t, r.x, r.y); ctx.restore();
      area = rectUnion(area, r);
    }
    return area;
  },
  /* For the stage while a selection floats (Stage.buildLive). */
  drawLive(ctx, f = this.f, pt = f.parts[f.parts.length - 1]) {
    if (pt.link) this.drawJoins(ctx, f, pt.link);
    this.drawTo(ctx, f, pt.canvas);
  },
  setConnect(on) {
    Prefs.tool('select').connect = on; Prefs.save();
    if (this.f) { if (on) this.linkAll(this.f); else for (const pt of this.f.parts) pt.link = null; Stage.dirty(); }
    UI.toast(on ? 'Keep lines connected: new lines join what you move to the lines it was attached to' : 'Lift out: the selection comes loose when you move it', 2600);
  },
  drawTo(ctx, f = this.f, canvas = f.canvas) {
    ctx.save();
    ctx.translate(f.cx, f.cy);
    ctx.rotate(f.rot);
    ctx.scale(f.sx, f.sy);
    ctx.imageSmoothingEnabled = !(f.rot === 0 && Math.abs(f.sx) === 1 && Math.abs(f.sy) === 1);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, -f.w / 2, -f.h / 2);
    ctx.restore();
  },
  local(f, u, v) {
    const c = Math.cos(f.rot), s = Math.sin(f.rot), lx = u * f.w / 2 * f.sx, ly = v * f.h / 2 * f.sy;
    return { x: f.cx + lx * c - ly * s, y: f.cy + lx * s + ly * c };
  },
  bounds(f) {
    const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => this.local(f, u, v));
    const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
    const x0 = Math.floor(Math.min(...xs)) - 1, y0 = Math.floor(Math.min(...ys)) - 1;
    return { x: x0, y: y0, w: Math.ceil(Math.max(...xs)) + 1 - x0, h: Math.ceil(Math.max(...ys)) + 1 - y0 };
  },
  handles() {
    const f = this.f, out = [];
    for (const [u, v] of [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]]) {
      const w0 = this.local(f, u, v), w = Mega.fromLayer(w0.x, w0.y), s = Stage.toScreen(w.x, w.y); // a moved layer (Mega Studio)
      out.push({ u, v, x: s.x, y: s.y });
    }
    const c0 = Mega.fromLayer(f.cx, f.cy), top = out[1], c = Stage.toScreen(c0.x, c0.y);
    let dx = top.x - c.x, dy = top.y - c.y;
    const L = Math.hypot(dx, dy);
    if (L < 1) { dx = 0; dy = -1; } else { dx /= L; dy /= L; }
    out.push({ rot: true, x: top.x + dx * 30, y: top.y + dy * 30, bx: top.x, by: top.y });
    return out;
  },
  inside(d) {
    const f = this.f, c = Math.cos(-f.rot), s = Math.sin(-f.rot), dx = d.x - f.cx, dy = d.y - f.cy;
    const lx = (dx * c - dy * s) / f.sx, ly = (dx * s + dy * c) / f.sy;
    return Math.abs(lx) <= f.w / 2 && Math.abs(ly) <= f.h / 2;
  },
  hit(p) {
    const R = p.type === 'mouse' ? 11 : 22, hs = this.handles();
    const rot = hs[8];
    if (Math.hypot(rot.x - p.sx, rot.y - p.sy) <= R) return rot;
    const small = Math.hypot(hs[0].x - hs[4].x, hs[0].y - hs[4].y) < 48;
    if (small && this.inside(p)) return { move: true };
    for (let i = 0; i < 8; i++) {
      if (small && (hs[i].u === 0 || hs[i].v === 0)) continue;
      if (Math.hypot(hs[i].x - p.sx, hs[i].y - p.sy) <= R) return hs[i];
    }
    if (this.inside(p)) return { move: true };
    return null;
  },

  /* ---------- pointer interaction (called by Tools before the active tool) ---------- */
  /* A plain lasso, like FlipaClip (Luke, 2026-12-06: no bar of buttons at the top): drag it to move it, the handles
     scale and turn it, tapping outside puts it down. Touch and hold it (or right-click) for everything else. */
  pointerDown(p) {
    const f = this.f;
    if (!f) return false;
    const hp = this.hit(p);
    if (!hp) { this.commit(); return true; }
    this.drag = { hp, p0: p, cx: f.cx, cy: f.cy, sx: f.sx, sy: f.sy, rot: f.rot };
    clearTimeout(this.holdTimer);
    if (hp.move) this.holdTimer = setTimeout(() => {
      const d = this.drag;
      if (!d || d.moved || this.f !== f) return;
      this.drag = null; // the touch that follows doesn't move it
      const r = Stage.over.getBoundingClientRect();
      this.menu({ x: r.left + p.sx, y: r.top + p.sy });
    }, 500);
    return true;
  },
  pointerMove(p) {
    const d = this.drag, f = this.f;
    if (!d || !f) return;
    if (!d.moved) {
      if (Math.hypot(p.sx - d.p0.sx, p.sy - d.p0.sy) < 6) return; // a hold (for the menu) jiggles a little
      d.moved = true;
      clearTimeout(this.holdTimer);
    }
    if (d.hp.move) {
      const dx = p.x - d.p0.x, dy = p.y - d.p0.y;
      const free = f.rot !== 0 || Math.abs(f.sx) !== 1 || Math.abs(f.sy) !== 1;
      f.cx = d.cx + (free ? dx : Math.round(dx));
      f.cy = d.cy + (free ? dy : Math.round(dy));
    } else if (d.hp.rot) {
      let a = d.rot + Math.atan2(p.y - f.cy, p.x - f.cx) - Math.atan2(d.p0.y - d.cy, d.p0.x - d.cx);
      if (p.shift) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
      f.rot = a;
    } else {
      const { u, v } = d.hp, c = Math.cos(f.rot), s = Math.sin(f.rot);
      const ax = -u * f.w / 2 * d.sx, ay = -v * f.h / 2 * d.sy;           // opposite handle stays put
      const Ax = d.cx + ax * c - ay * s, Ay = d.cy + ax * s + ay * c;
      const qx = p.x - Ax, qy = p.y - Ay, lx = qx * c + qy * s, ly = -qx * s + qy * c;
      let nsx = d.sx, nsy = d.sy;
      if (u && v && !p.shift) {                                           // corners keep the shape
        const vx = u * f.w * d.sx, vy = v * f.h * d.sy;
        const k = (lx * vx + ly * vy) / (vx * vx + vy * vy);
        nsx = d.sx * k; nsy = d.sy * k;
      } else {
        if (u) nsx = lx / (u * f.w);
        if (v) nsy = ly / (v * f.h);
      }
      const minS = 2 / Math.max(f.w, f.h);
      if (Math.abs(nsx) < minS) nsx = minS * (Math.sign(nsx) || 1);
      if (Math.abs(nsy) < minS) nsy = minS * (Math.sign(nsy) || 1);
      f.sx = nsx; f.sy = nsy;
      const hx = u * f.w / 2 * nsx, hy = v * f.h / 2 * nsy;
      f.cx = Ax + hx * c - hy * s; f.cy = Ay + hx * s + hy * c;
    }
    Stage.dirty();
  },
  pointerUp() { clearTimeout(this.holdTimer); this.drag = null; Stage.dirty(); },
  /* Everything you can do with the selection, at a point on the screen (touch and hold, or right-click). */
  menu(at) {
    if (!this.f) return;
    const connect = !!Prefs.tool('select').connect;
    UI.menu(at, [
      { label: 'Copy', icon: 'copy', hint: 'Ctrl+C', onClick: () => this.copy() },
      { label: 'Cut', icon: 'cut', hint: 'Ctrl+X', onClick: () => this.cut() },
      { label: 'Stamp a copy', icon: 'duplicate', onClick: () => this.stamp() },
      '-',
      { label: 'Flip left–right', icon: 'flip-h', onClick: () => this.flip('h') },
      { label: 'Flip upside down', icon: 'flip-v', onClick: () => this.flip('v') },
      { label: 'Turn 90°', icon: 'rotate-cw', onClick: () => this.rotate90() },
      { label: 'Keep lines connected', icon: 'merge', checked: connect, onClick: () => this.setConnect(!connect) },
      '-',
      { label: 'Fill it with the colour', icon: 'bucket', onClick: () => this.fillArea() },
      { label: 'Recolour the drawing', icon: 'droplet', onClick: () => this.recolor() },
      this.multi() ? null : { label: 'Make it a character part', icon: 'figure', onClick: () => Rig.fromSelection(at) },
      '-',
      { label: 'Put it back', icon: 'close', hint: 'Esc', onClick: () => this.cancel() },
      { label: 'Delete', icon: 'trash', hint: 'Del', danger: true, onClick: () => this.remove() },
    ]);
  },

  drawOverlay(o) {
    const f = this.f;
    if (!f) return;
    const hs = this.handles(), corners = [hs[0], hs[2], hs[4], hs[6]];
    o.save();
    o.lineWidth = 1.5;
    const outline = () => { o.beginPath(); corners.forEach((q, i) => (i ? o.lineTo(q.x, q.y) : o.moveTo(q.x, q.y))); o.closePath(); o.stroke(); };
    o.strokeStyle = 'rgba(0,0,0,.75)'; o.setLineDash([]); outline();
    o.strokeStyle = '#fff'; o.setLineDash([6, 5]); outline();
    o.setLineDash([]);
    const rot = hs[8];
    o.strokeStyle = '#fff'; o.beginPath(); o.moveTo(rot.bx, rot.by); o.lineTo(rot.x, rot.y); o.stroke();
    o.fillStyle = '#ffc933'; o.strokeStyle = '#1a2030'; o.lineWidth = 1.5;
    o.beginPath(); o.arc(rot.x, rot.y, 7, 0, TAU); o.fill(); o.stroke();
    const small = Math.hypot(hs[0].x - hs[4].x, hs[0].y - hs[4].y) < 48;
    o.fillStyle = '#fff';
    for (let i = 0; i < 8; i++) {
      if (small && (hs[i].u === 0 || hs[i].v === 0)) continue;
      o.beginPath(); o.rect(hs[i].x - 5, hs[i].y - 5, 10, 10); o.fill(); o.stroke();
    }
    o.restore();
  },

};
