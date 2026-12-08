'use strict';
/* Character rigging (cut-out animation). A character is a set of parts (drawings) joined at pivots
   ("joints"). Pose it on a few key frames and the frames in between are worked out here with plain
   maths: no internet, no AI. A character lives on its own layer:
   layer.rig = {
     id, name, place: { x, y, s },              // where the whole character sits (canvas resize moves this)
     parts: [{ id, name, parent, rx, ry,        // drawing order, bottom first; rx/ry = joint in the parent's space
               imgs: [{ c, url, ox, oy, k }] }], // versions of the drawing (mouth shapes...), top-left from the joint
     keys: { [frameId]: { ease, pose: { [partId]: { r, x, y, s, f, v, b } } } },
   }
   pose: r turn (degrees), x/y move, s size, f flipped, v version, b bend (degrees). */
const POSE0 = Object.freeze({ r: 0, x: 0, y: 0, s: 1, f: false, v: 0, b: 0 });
const RIG_EASES = [['smooth', 'Smooth (eases in and out)'], ['linear', 'Even speed'], ['step', 'Snap (no in-between)']];

const RigMath = {
  mul(a, b) {
    return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
      a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  },
  apply(m, x, y) { return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] }; },
  inv(m) {
    const d = m[0] * m[3] - m[1] * m[2] || 1e-9;
    return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
  },
  /* A direction (not a point) in the matrix's input space. */
  back(m, dx, dy) { const i = this.inv(m); return { x: i[0] * dx + i[2] * dy, y: i[1] * dx + i[3] * dy }; },
  wrap(a) { return a - TAU * Math.round(a / TAU); },
};

const Rig = {
  sel: null, drag: null, clip: null, onStage: false,

  s() { return Prefs.tool('rig'); },
  /* The character being posed: the current layer, or the rigged group the current layer is part of. */
  layer() { const l = Doc.p && Doc.layer; if (!l) return null; if (l.rig) return l; return Doc.riggedGroupOf(l); },
  flat(group) { return BoneRig.flat(group); },
  rigLayers() { return Doc.p ? Doc.p.layers.filter((l) => l.rig) : []; },
  selPart(rig) { return rig && rig.parts.find((p) => p.id === this.sel) || null; },

  /* ---------- data ---------- */
  makeImg(canvas, ox, oy, k = 1) { return { c: canvas, url: canvas.toDataURL('image/png'), ox, oy, k }; },
  clone(rig) {
    if (BoneRig.is(rig)) return BoneRig.clone(rig);
    return { id: rig.id, name: rig.name, place: { ...rig.place }, parts: rig.parts.map((p) => ({ ...p, imgs: p.imgs.slice() })), keys: JSON.parse(JSON.stringify(rig.keys)) };
  },
  toData(rig, keepKeys = true) {
    if (BoneRig.is(rig)) return BoneRig.toData(rig, keepKeys);
    const live = Doc.p ? new Set(Doc.p.frames.map((f) => f.id)) : null, keys = {};
    if (keepKeys) for (const id in rig.keys) if (!live || live.has(id)) keys[id] = rig.keys[id];
    return {
      id: rig.id, name: rig.name, place: { ...rig.place }, keys: JSON.parse(JSON.stringify(keys)),
      parts: rig.parts.map((p) => ({ id: p.id, name: p.name, parent: p.parent || null, rx: p.rx, ry: p.ry,
        imgs: p.imgs.map((i) => ({ url: i.url, ox: i.ox, oy: i.oy, k: i.k })) })),
    };
  },
  async loadImg(url) {
    const im = new Image();
    im.src = url;
    await im.decode();
    const c = createCanvas(im.naturalWidth, im.naturalHeight);
    c.getContext('2d').drawImage(im, 0, 0);
    return c;
  },
  async fromData(d) {
    if (d && d.kind === 'bones') return BoneRig.fromData(d);
    const parts = [];
    for (const p of d.parts || []) {
      const imgs = [];
      for (const i of p.imgs || []) {
        try { imgs.push({ c: await this.loadImg(i.url), url: i.url, ox: +i.ox || 0, oy: +i.oy || 0, k: +i.k || 1 }); }
        catch (e) { console.warn('A character drawing could not be read', e); }
      }
      if (imgs.length) parts.push({ id: p.id || uid(), name: p.name || 'Part', parent: p.parent || null, rx: +p.rx || 0, ry: +p.ry || 0, imgs });
    }
    const ids = new Set(parts.map((p) => p.id));
    for (const p of parts) if (p.parent && !ids.has(p.parent)) p.parent = null;
    return { id: d.id || uid(), name: d.name || 'Character', place: { x: 0, y: 0, s: 1, ...(d.place || {}) }, parts, keys: d.keys || {} };
  },

  /* ---------- timing: which frames are key poses, and the in-betweens ---------- */
  timing() {
    const p = Doc.p, t = this._t;
    if (t && t.rev === Doc.rev && t.frames === p.frames && t.n === p.frames.length) return t;
    const index = new Map();
    p.frames.forEach((f, i) => index.set(f.id, i));
    return (this._t = { rev: Doc.rev, frames: p.frames, n: p.frames.length, index, starts: Doc.starts() });
  },
  sorted(rig) {
    const t = this.timing();
    if (rig._sorted && rig._sortedT === t) return rig._sorted;
    const list = [];
    for (const id in rig.keys) { const i = t.index.get(id); if (i != null) list.push({ i, k: rig.keys[id] }); }
    list.sort((a, b) => a.i - b.i);
    Object.defineProperty(rig, '_sorted', { value: list, writable: true, configurable: true });
    Object.defineProperty(rig, '_sortedT', { value: t, writable: true, configurable: true });
    return list;
  },
  ease(t, kind) { return kind === 'linear' ? t : kind === 'step' ? 0 : t * t * (3 - 2 * t); },
  /* The pose shown on frame fi: a key pose, or worked out from the key poses on either side. */
  poseAt(rig, fi) {
    if (BoneRig.is(rig)) return BoneRig.poseAt(rig, fi);
    const list = this.sorted(rig);
    if (!list.length) return {};
    if (fi <= list[0].i) return list[0].k.pose;
    const last = list[list.length - 1];
    if (fi >= last.i) return last.k.pose;
    let a = 0;
    while (list[a + 1].i <= fi) a++;
    const A = list[a], B = list[a + 1];
    if (A.i === fi || A.k.ease === 'step') return A.k.pose;
    const st = this.timing().starts;
    const t = this.ease((st[fi] - st[A.i]) / ((st[B.i] - st[A.i]) || 1), A.k.ease);
    const out = {};
    for (const part of rig.parts) {
      const p = A.k.pose[part.id] || POSE0, q = B.k.pose[part.id] || POSE0;
      out[part.id] = { r: lerp(p.r, q.r, t), x: lerp(p.x, q.x, t), y: lerp(p.y, q.y, t), s: lerp(p.s, q.s, t), f: !!p.f, v: p.v | 0, b: lerp(p.b || 0, q.b || 0, t) };
    }
    return out;
  },
  /* Set-up mode shows the character in its rest pose (how it was drawn). */
  showRest(layer) { return Tools.id === 'rig' && this.s().mode === 'setup' && Doc.p && Doc.layer === layer; },
  livePose(layer, frame, stage) {
    if (stage && this.showRest(layer)) return {};
    return this.poseAt(layer.rig, this.timing().index.get(frame.id) ?? 0);
  },

  /* ---------- geometry ---------- */
  axisOf(part) {
    const im = part.imgs[0], key = im.ox + ',' + im.oy + ',' + im.k;
    if (part._axis && part._axis.key === key) return part._axis;
    const w = im.c.width * im.k, h = im.c.height * im.k, cx = im.ox + w / 2, cy = im.oy + h / 2;
    const alpha = Math.abs(cx) >= Math.abs(cy) ? (cx >= 0 ? 0 : Math.PI) : (cy >= 0 ? Math.PI / 2 : -Math.PI / 2);
    const ca = Math.round(Math.cos(alpha)), sa = Math.round(Math.sin(alpha));
    const L = Math.max(...[[im.ox, im.oy], [im.ox + w, im.oy], [im.ox, im.oy + h], [im.ox + w, im.oy + h]].map(([x, y]) => x * ca + y * sa));
    const axis = { key, ca, sa, L: Math.max(1, L) };
    Object.defineProperty(part, '_axis', { value: axis, writable: true, configurable: true });
    return axis;
  },
  /* Bending curls a part evenly along its length, starting at its joint. */
  bendPoint(info, x, y) {
    const u = x * info.ca + y * info.sa, v = -x * info.sa + y * info.ca;
    if (u <= 0 || Math.abs(info.k) < 1e-7) return { x, y, a: 0 };
    const th = info.k * u, cu = Math.sin(th) / info.k - v * Math.sin(th), cv = (1 - Math.cos(th)) / info.k + v * Math.cos(th);
    return { x: cu * info.ca - cv * info.sa, y: cu * info.sa + cv * info.ca, a: th };
  },
  /* World matrix of every part for a pose (parents before children). */
  world(rig, pose) {
    const out = new Map(), pl = rig.place, base = [pl.s, 0, 0, pl.s, pl.x, pl.y];
    const byId = new Map(rig.parts.map((p) => [p.id, p]));
    const visit = (part) => {
      if (out.has(part.id)) return out.get(part.id);
      out.set(part.id, null); // guards against a loop of parents
      const q = pose[part.id] || POSE0, par = part.parent && byId.get(part.parent), pw = par ? visit(par) : null;
      let px = part.rx + q.x, py = part.ry + q.y, extra = 0;
      if (pw && pw.bend) { const r = this.bendPoint(pw.bend, px, py); px = r.x; py = r.y; extra = r.a; }
      const a = q.r * Math.PI / 180 + extra, c = Math.cos(a) * q.s, s = Math.sin(a) * q.s, fx = q.f ? -1 : 1;
      const m = RigMath.mul(pw ? pw.m : base, [c * fx, s * fx, -s, c, px, py]);
      const w = { m, q, part, bend: q.b ? { ...this.axisOf(part), k: (q.b * Math.PI / 180) / this.axisOf(part).L } : null };
      out.set(part.id, w);
      return w;
    };
    for (const p of rig.parts) visit(p);
    return out;
  },
  img(part, q) { return part.imgs[Math.min(part.imgs.length - 1, Math.max(0, q.v | 0))] || part.imgs[0]; },
  rotated(im, info) {
    const key = info.ca + ',' + info.sa + ',' + im.ox + ',' + im.oy;
    if (im._rot && im._rot.key === key) return im._rot;
    const w = im.c.width * im.k, h = im.c.height * im.k, ca = info.ca, sa = info.sa;
    const pts = [[im.ox, im.oy], [im.ox + w, im.oy], [im.ox, im.oy + h], [im.ox + w, im.oy + h]].map(([x, y]) => [x * ca + y * sa, -x * sa + y * ca]);
    const u0 = Math.min(...pts.map((p) => p[0])), v0 = Math.min(...pts.map((p) => p[1]));
    const W = Math.max(1, Math.round(Math.max(...pts.map((p) => p[0])) - u0)), H = Math.max(1, Math.round(Math.max(...pts.map((p) => p[1])) - v0));
    const c = createCanvas(W, H), x = c.getContext('2d');
    x.setTransform(ca, -sa, sa, ca, -u0, -v0);
    x.drawImage(im.c, im.ox, im.oy, w, h);
    const r = { key, c, u0, v0 };
    Object.defineProperty(im, '_rot', { value: r, writable: true, configurable: true });
    return r;
  },
  drawPart(ctx, w) {
    const im = this.img(w.part, w.q), m = w.m;
    ctx.save();
    ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    if (!w.bend) ctx.drawImage(im.c, im.ox, im.oy, im.c.width * im.k, im.c.height * im.k);
    else {
      const info = w.bend, r = this.rotated(im, info), W = r.c.width, H = r.c.height;
      ctx.transform(info.ca, info.sa, -info.sa, info.ca, 0, 0); // into the part's length-wise frame
      const back = clamp(-r.u0, 0, W);                           // behind the joint: no bend
      if (back > 0) ctx.drawImage(r.c, 0, 0, back, H, r.u0, r.v0, back, H);
      // Thin enough slices that the outer edge of the curl has no gaps.
      const start = Math.max(0, r.u0), end = r.u0 + W, reach = Math.max(Math.abs(r.v0), Math.abs(r.v0 + H), 1);
      const n = clamp(Math.ceil((end - start) * Math.max(1 / 3, Math.abs(info.k) * reach / 0.6)), 1, 360), step = (end - start) / n;
      for (let i = 0; i < n; i++) {
        const ua = start + i * step, th = info.k * ua, sx = ua - r.u0, sw = Math.min(step * 2 + 0.6, W - sx);
        if (sw <= 0) continue;
        ctx.save();
        if (Math.abs(info.k) < 1e-7) ctx.translate(ua, 0);
        else { ctx.translate(Math.sin(th) / info.k, (1 - Math.cos(th)) / info.k); ctx.rotate(th); }
        ctx.drawImage(r.c, sx, 0, sw, H, 0, r.v0, sw, H);
        ctx.restore();
      }
    }
    ctx.restore();
  },
  /* Called by Render.drawLayers for a character layer. */
  draw(ctx, layer, frame) {
    const rig = layer.rig;
    if (BoneRig.is(rig)) { BoneRig.draw(ctx, layer, frame); return; }
    if (!rig || !rig.parts.length) return;
    const world = this.world(rig, this.livePose(layer, frame, this.onStage));
    for (const part of rig.parts) { const w = world.get(part.id); if (w) this.drawPart(ctx, w); }
  },
  /* The top part with drawing within `radius` canvas pixels of (x, y). */
  partAt(layer, pose, x, y, radius) {
    const rig = layer.rig, world = this.world(rig, pose);
    const R = clamp(Math.round(radius), 1, 24), size = 2 * R + 1;
    if (!this._hit || this._hit.width !== size) { this._hit = createCanvas(size, size); this._hitx = this._hit.getContext('2d', { willReadFrequently: true }); }
    const g = this._hitx;
    for (let i = rig.parts.length - 1; i >= 0; i--) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, size, size);
      g.setTransform(1, 0, 0, 1, R - x, R - y);
      this.drawPart(g, world.get(rig.parts[i].id));
      const d = g.getImageData(0, 0, size, size).data;
      for (let j = 3; j < d.length; j += 4) if (d[j] > 24) return rig.parts[i];
    }
    return null;
  },
  /* Rest pose: joint of a part in the character's own units. */
  restPivots(rig) {
    const w = this.world(rig, {}), pl = rig.place, out = new Map();
    for (const p of rig.parts) { const m = w.get(p.id).m; out.set(p.id, { x: (m[4] - pl.x) / pl.s, y: (m[5] - pl.y) / pl.s }); }
    return out;
  },
  restBox(rig, part, world) {
    const im = part.imgs[0], m = world.get(part.id).m, w = im.c.width * im.k, h = im.c.height * im.k;
    const pts = [[im.ox, im.oy], [im.ox + w, im.oy], [im.ox, im.oy + h], [im.ox + w, im.oy + h]].map(([x, y]) => RigMath.apply(m, x, y));
    const x0 = Math.min(...pts.map((p) => p.x)), y0 = Math.min(...pts.map((p) => p.y));
    return { x: x0, y: y0, w: Math.max(...pts.map((p) => p.x)) - x0, h: Math.max(...pts.map((p) => p.y)) - y0 };
  },
  descendants(rig, id) {
    const out = new Set([id]);
    let grew = true;
    while (grew) { grew = false; for (const p of rig.parts) if (p.parent && out.has(p.parent) && !out.has(p.id)) { out.add(p.id); grew = true; } }
    return out;
  },

  /* ---------- building characters ---------- */
  /* pieces: [{ name, canvas, x, y }] in canvas pixels. Joints and connections are guessed:
     the most central (or biggest) piece is the body; each other piece joins at its edge that faces
     the body, to the piece it overlaps there that is furthest out (hand -> lower arm -> upper arm -> body). */
  addPieces(rig, pieces) {
    const pl = rig.place, center = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 }), dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const area = (b) => b.w * b.h;
    const restW = this.world(rig, {});
    const known = rig.parts.map((part) => ({ part, box: this.restBox(rig, part, restW), pivot: { x: restW.get(part.id).m[4], y: restW.get(part.id).m[5] } }));
    const items = pieces.map((pc) => ({ pc, box: { x: pc.x, y: pc.y, w: pc.canvas.width, h: pc.canvas.height } }));
    const rootItem = known.find((k) => !k.part.parent);
    let rootBox = rootItem ? rootItem.box : null;
    if (!rootBox) rootBox = items.slice().sort((a, b) => area(b.box) - area(a.box))[0].box;
    const rc = center(rootBox);
    items.sort((a, b) => dist(center(a.box), rc) - dist(center(b.box), rc));
    const made = new Map();
    for (const it of items) {
      const b = it.box;
      let pivot, parent = null;
      if (!known.length) pivot = center(b);
      else {
        const inset = (n) => Math.min(n * 0.12, 14);
        const mids = [{ x: b.x + b.w / 2, y: b.y + inset(b.h) }, { x: b.x + b.w / 2, y: b.y + b.h - inset(b.h) },
          { x: b.x + inset(b.w), y: b.y + b.h / 2 }, { x: b.x + b.w - inset(b.w), y: b.y + b.h / 2 }];
        pivot = mids.sort((m, n) => dist(m, rc) - dist(n, rc))[0];
        const inside = known.filter((k) => pivot.x >= k.box.x - 6 && pivot.x <= k.box.x + k.box.w + 6 && pivot.y >= k.box.y - 6 && pivot.y <= k.box.y + k.box.h + 6);
        if (inside.length) parent = inside.sort((m, n) => dist(center(n.box), rc) - dist(center(m.box), rc))[0];
        else {
          const gap = (k) => Math.hypot(Math.max(k.box.x - pivot.x, 0, pivot.x - k.box.x - k.box.w), Math.max(k.box.y - pivot.y, 0, pivot.y - k.box.y - k.box.h));
          parent = known.slice().sort((m, n) => gap(m) - gap(n))[0];
        }
      }
      const rp = { x: (pivot.x - pl.x) / pl.s, y: (pivot.y - pl.y) / pl.s };
      const pp = parent ? { x: (parent.pivot.x - pl.x) / pl.s, y: (parent.pivot.y - pl.y) / pl.s } : { x: 0, y: 0 };
      const k = 1 / pl.s;
      const part = { id: uid(), name: it.pc.name || 'Part ' + (rig.parts.length + 1), parent: parent ? parent.part.id : null,
        rx: rp.x - pp.x, ry: rp.y - pp.y,
        imgs: [this.makeImg(it.pc.canvas, (b.x - pl.x) / pl.s - rp.x, (b.y - pl.y) / pl.s - rp.y, k)] };
      known.push({ part, box: b, pivot });
      made.set(it.pc, part);
    }
    // Drawing order follows the order the pieces came in (layer order), not the joining order.
    const added = pieces.map((pc) => made.get(pc));
    rig.parts.push(...added);
    return added;
  },
  build(name, pieces) {
    const rig = { id: uid(), name, place: { x: 0, y: 0, s: 1 }, parts: [], keys: {} };
    this.addPieces(rig, pieces);
    return rig;
  },
  pieceFromCell(layer, frame = Doc.frame) {
    const c = Doc.cloneCell(frame.cells[layer.id]);
    return c && c.canvas ? { name: layer.name, canvas: c.canvas, x: c.x, y: c.y } : null;
  },
  /* A new character layer, placed above `at`. */
  insertLayer(rig, at) {
    const p = Doc.p, l = Doc.newLayer(rig.name);
    l.rig = rig;
    p.layers.splice(at, 0, l);
    Doc.li = at;
    return l;
  },
  usableLayers() {
    const f = Doc.frame;
    return Doc.p.layers.map((l, i) => ({ l, i })).filter(({ l }) => !l.rig && l.kind !== 'group' && !Doc.riggedGroupOf(l) && f.cells[l.id] && f.cells[l.id].canvas && trimBounds(f.cells[l.id].canvas));
  },
  fromLayersDialog() {
    if (Selection.f) Selection.commit();
    const cands = this.usableLayers();
    if (!cands.length) {
      UI.alert('Draw the parts first', 'Draw each body part (head, body, arms, legs...) on its own layer in this frame, then come back here. You can also cut parts out of one drawing with the lasso and press the stick-figure button in the selection bar.');
      return;
    }
    const picked = new Set(cands.map((c) => c.l.id));
    const name = h('input', { class: 'inp', value: 'Character ' + (this.rigLayers().length + 1), maxlength: 40 });
    let hide = true;
    const list = h('div', { class: 'rig-pick' }, cands.slice().reverse().map(({ l }) => UI.toggle({ label: l.name, value: true, onChange: (v) => { if (v) picked.add(l.id); else picked.delete(l.id); } })));
    UI.modal({
      title: 'Make a character from layers', cls: 'rig-modal',
      body: h('div', { class: 'rig-dialog' },
        h('p', null, 'Each layer becomes one part (its drawing on this frame). The joints are guessed for you; you can fix them afterwards.'),
        UI.field('Name', name), h('div', { class: 'fl' }, 'Parts'), list,
        UI.toggle({ label: 'Hide the original layers', value: true, onChange: (v) => { hide = v; } })),
      buttons: [{ label: 'Cancel' }, { label: 'Make character', primary: true, onClick: () => {
        const chosen = cands.filter((c) => picked.has(c.l.id));
        if (!chosen.length) { UI.toast('Pick at least one layer'); return false; }
        const pieces = chosen.map((c) => this.pieceFromCell(c.l)).filter(Boolean);
        const rigName = name.value.trim() || 'Character';
        Doc.change('Make character', () => {
          const rig = this.build(rigName, pieces);
          if (hide) for (const c of chosen) c.l.visible = false;
          this.insertLayer(rig, Math.max(...chosen.map((c) => c.i)) + 1);
        });
        this.afterCreate();
      } }],
    });
  },
  afterCreate() {
    this.sel = null;
    this.s().mode = 'setup'; Prefs.save();
    Tools.set('rig');
    this.changed();
    Editor.toggleOptions(true);
    UI.toast('Character made. Check the orange joint dots, then switch to Pose.', 4200);
  },
  /* Selection bar: turn the selected drawing into a part. */
  fromSelection(anchor) {
    const f = Selection.f;
    if (!f) return;
    const b = Selection.bounds(f), c = createCanvas(Math.max(1, b.w), Math.max(1, b.h)), x = c.getContext('2d');
    x.translate(-b.x, -b.y);
    Selection.drawTo(x, f);
    const t = trimBounds(c);
    if (!t) { UI.toast('The selection is empty'); return; }
    const piece = { name: null, canvas: cropCanvas(c, t.x, t.y, t.w, t.h), x: b.x + t.x, y: b.y + t.y };
    const cut = () => { Selection.remove('Cut out a character part'); };
    // A part takes its layer's name ("Arm"), unless the layer still has a default name.
    const named = /^Layer \d+$/.test(f.layer.name) ? null : f.layer.name;
    const items = this.rigLayers().filter((l) => !BoneRig.is(l.rig)).map((l) => ({ label: `Add as a part of "${l.rig.name}"`, icon: 'figure', onClick: () => {
      cut();
      Doc.change('Add character part', () => { piece.name = named || 'Part ' + (l.rig.parts.length + 1); this.addPieces(l.rig, [piece]); });
      this.changed();
      UI.toast(`Added to "${l.rig.name}". Select the next part, or pick the Rig tool to check its joints.`, 3600);
    } }));
    const target = this.rigLayers().find((l) => !BoneRig.is(l.rig) && this.selPart(l.rig));
    if (target) {
      const part = this.selPart(target.rig);
      items.push({ label: `Add as another version of "${part.name}"`, icon: 'duplicate', onClick: () => {
        cut();
        Doc.change('Add part version', () => this.addVersion(target.rig, part, piece));
        this.changed();
        UI.toast(`"${part.name}" now has ${part.imgs.length} versions. Pick one in Pose mode.`, 3200);
      } });
    }
    items.push({ label: 'Start a new character with it', icon: 'plus', onClick: () => {
      cut();
      const at = Doc.li + 1, keep = Doc.li;
      Doc.change('Make character', () => {
        piece.name = named || 'Body';
        const rig = this.build('Character ' + (this.rigLayers().length + 1), [piece]);
        this.insertLayer(rig, at);
        Doc.li = keep; // stay on the drawing so the next part can be selected
      });
      this.changed();
      UI.toast('New character started. Select the next part and add it to this character.', 3600);
    } });
    UI.menu(anchor, items);
  },
  addVersion(rig, part, piece) {
    const w = this.world(rig, {}).get(part.id).m, local = RigMath.apply(RigMath.inv(w), piece.x, piece.y);
    part.imgs = [...part.imgs, this.makeImg(piece.canvas, local.x, local.y, 1 / rig.place.s)];
  },
  layerPickDialog(title, note, action) {
    const cands = this.usableLayers();
    if (!cands.length) { UI.alert('Nothing to add', 'Draw it on another layer in this frame first.'); return; }
    let chosen = cands[cands.length - 1].l.id, hide = true;
    UI.modal({
      title, body: h('div', { class: 'rig-dialog' }, h('p', null, note),
        UI.field('Layer', UI.select({ options: cands.slice().reverse().map(({ l }) => [l.id, l.name]), value: chosen, onChange: (v) => { chosen = v; } })),
        UI.toggle({ label: 'Hide that layer afterwards', value: true, onChange: (v) => { hide = v; } })),
      buttons: [{ label: 'Cancel' }, { label: 'Add', primary: true, onClick: () => {
        const l = Doc.p.layers.find((x) => x.id === chosen), piece = l && this.pieceFromCell(l);
        if (!piece) return;
        Doc.change(title, () => { action(piece); if (hide) l.visible = false; });
        this.changed();
      } }],
    });
  },

  /* ---------- set-up edits (rest pose, apply to every frame) ---------- */
  setParent(rig, part, parentId) {
    if (parentId && this.descendants(rig, part.id).has(parentId)) { UI.toast('A part can’t join to one of its own children'); return; }
    const piv = this.restPivots(rig), me = piv.get(part.id), pp = parentId ? piv.get(parentId) : { x: 0, y: 0 };
    part.parent = parentId || null;
    part.rx = me.x - pp.x; part.ry = me.y - pp.y;
  },
  autoConnect(rig) {
    const pieces = rig.parts.map((p) => p);
    const piv = this.restPivots(rig), world = this.world(rig, {});
    const boxes = new Map(rig.parts.map((p) => [p.id, this.restBox(rig, p, world)]));
    const area = (b) => b.w * b.h, center = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
    const root = pieces.slice().sort((a, b) => area(boxes.get(b.id)) - area(boxes.get(a.id)))[0];
    const rc = center(boxes.get(root.id)), d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const order = pieces.slice().sort((a, b) => d(center(boxes.get(a.id)), rc) - d(center(boxes.get(b.id)), rc));
    const done = [], pl = rig.place, parents = new Map();
    for (const part of order) {
      const pv = { x: piv.get(part.id).x * pl.s + pl.x, y: piv.get(part.id).y * pl.s + pl.y };
      let parent = null;
      if (done.length) {
        const inside = done.filter((o) => { const b = boxes.get(o.id); return pv.x >= b.x - 6 && pv.x <= b.x + b.w + 6 && pv.y >= b.y - 6 && pv.y <= b.y + b.h + 6; });
        parent = inside.length ? inside.sort((m, n) => d(center(boxes.get(n.id)), rc) - d(center(boxes.get(m.id)), rc))[0]
          : done.slice().sort((m, n) => d(center(boxes.get(m.id)), pv) - d(center(boxes.get(n.id)), pv))[0];
      }
      parents.set(part.id, parent ? parent.id : null);
      done.push(part);
    }
    for (const part of rig.parts) {
      const pid = parents.get(part.id), me = piv.get(part.id), pp = pid ? piv.get(pid) : { x: 0, y: 0 };
      part.parent = pid; part.rx = me.x - pp.x; part.ry = me.y - pp.y;
    }
  },
  /* Move a part's joint without moving its drawing. d is in the character's units. */
  moveJoint(rig, part, dx, dy) {
    part.imgs = part.imgs.map((i) => ({ c: i.c, url: i.url, ox: i.ox - dx, oy: i.oy - dy, k: i.k }));
    part.rx += dx; part.ry += dy;
    for (const ch of rig.parts) if (ch.parent === part.id) { ch.rx -= dx; ch.ry -= dy; }
  },

  /* ---------- posing ---------- */
  keyAt(rig, frame = Doc.frame) { return rig.keys[frame.id] || null; },
  /* The key pose on this frame, made from what's shown there if it isn't a key yet. */
  editKey(rig) {
    if (BoneRig.is(rig)) return BoneRig.editKey(rig);
    const fid = Doc.frame.id;
    if (!rig.keys[fid]) {
      const shown = this.poseAt(rig, Doc.fi), pose = {};
      const prev = this.sorted(rig).filter((k) => k.i < Doc.fi).pop();
      for (const part of rig.parts) pose[part.id] = { ...POSE0, ...(shown[part.id] || {}) };
      rig.keys[fid] = { ease: prev ? prev.k.ease : 'smooth', pose };
      rig._sortedT = null;
    }
    const key = rig.keys[fid];
    for (const part of rig.parts) {
      const q = key.pose[part.id];
      if (!q) key.pose[part.id] = { ...POSE0 };
      else if (Object.isFrozen(q)) key.pose[part.id] = { ...q };
    }
    return key;
  },
  changed() {
    if (!Doc.p) return;
    for (const f of Doc.p.frames) f.v++;
    Doc.rev++;
    Doc.markDirty();
    Bus.emit('content');
    Stage.dirty();
  },
  /* One undo step for a run of slider moves: call before changing anything. */
  live(label) {
    if (!this.pending) this.pending = { label, before: Doc.snap() };
  },
  commitLive() {
    const p = this.pending;
    this.pending = null;
    if (p && Doc.p) { Doc.pushChange(p.label, p.before); this.changed(); }
  },
  /* A one-step, undoable change to the current character. */
  edit(label, fn) {
    const l = this.layer();
    if (!l) return;
    this.commitLive();
    Doc.change(label, () => fn(l.rig));
    this.changed();
    this.refresh();
  },

  /* ---------- pointer ---------- */
  down(p) {
    const layer = this.layer();
    if (!layer) {
      UI.toast(this.rigLayers().length ? 'Pick a character layer to pose it' : 'Make a character first (Rig settings)');
      Editor.toggleOptions(true);
      return;
    }
    if (!layer.visible) { UI.toast(`"${layer.name}" is hidden. Show it to pose it.`); return; }
    if (layer.locked) { UI.toast(`"${layer.name}" is locked. Unlock it to change it.`); return; }
    this.commitLive();
    Player.stop();
    if (BoneRig.is(layer.rig)) { if (!BoneRig.down(p, layer)) UI.toast('Drag a part of the character to pose it'); Stage.dirtyOverlay(); return; }
    const rig = layer.rig, setup = this.s().mode === 'setup', pose = setup ? {} : this.poseAt(rig, Doc.fi);
    const world = this.world(rig, pose), R = p.type === 'touch' ? 18 : p.type === 'pen' ? 14 : 10;
    let part = null, role = null;
    if (setup) {
      for (const pt of rig.parts.slice().reverse()) {
        const w = world.get(pt.id), s = Stage.toScreen(w.m[4], w.m[5]);
        if (Math.hypot(s.x - p.sx, s.y - p.sy) <= R) { part = pt; role = 'joint'; break; }
      }
    }
    if (!part) {
      part = this.partAt(layer, pose, p.x, p.y, R / Stage.zoom);
      if (part) role = setup ? 'place' : p.shift ? 'move' : this.s().drag;
    }
    const was = this.sel;
    this.sel = part ? part.id : null;
    if (was !== this.sel) this.refresh();
    Stage.dirtyOverlay();
    if (!part) return;
    const w = world.get(part.id);
    this.drag = { layer, part, role, start: p, last: p, before: Doc.snap(), moved: false, grab: RigMath.apply(RigMath.inv(w.m), p.x, p.y) };
  },
  move(p) {
    if (BoneRig.drag) { BoneRig.move(p); return; }
    const d = this.drag;
    if (!d) return;
    // A click just picks a part; only a real drag changes anything (and makes a key pose).
    if (!d.moved && Math.hypot(p.sx - d.start.sx, p.sy - d.start.sy) < 3) return;
    const rig = d.layer.rig, part = d.part, dx = p.x - d.last.x, dy = p.y - d.last.y;
    if (!dx && !dy && d.moved) return;
    if (d.role === 'joint' || d.role === 'place') {
      const world = this.world(rig, {}), par = part.parent && world.get(part.parent);
      const base = [rig.place.s, 0, 0, rig.place.s, rig.place.x, rig.place.y];
      if (d.role === 'joint') { const l = RigMath.back(world.get(part.id).m, dx, dy); this.moveJoint(rig, part, l.x, l.y); }
      else { const l = RigMath.back(par ? par.m : base, dx, dy); part.rx += l.x; part.ry += l.y; }
    } else {
      const key = this.editKey(rig), q = key.pose[part.id];
      const world = this.world(rig, key.pose), w = world.get(part.id);
      const par = part.parent && world.get(part.parent), pm = par ? par.m : [rig.place.s, 0, 0, rig.place.s, rig.place.x, rig.place.y];
      if (d.role === 'move' || (d.role === 'reach' && !part.parent)) {
        const l = RigMath.back(pm, dx, dy); q.x += l.x; q.y += l.y;
      } else if (d.role === 'turn') {
        const P = { x: w.m[4], y: w.m[5] };
        const a = RigMath.wrap(Math.atan2(p.y - P.y, p.x - P.x) - Math.atan2(d.last.y - P.y, d.last.x - P.x));
        q.r += a * 180 / Math.PI * this.spin(w);
      } else this.reach(rig, key.pose, part, d.grab, p);
    }
    d.last = p;
    d.moved = true;
    this.changed();
  },
  /* +1, or -1 when the part shows mirrored (a turn then looks the other way round). */
  spin(w) { const m = w.m; return Math.sign(m[0] * m[3] - m[1] * m[2]) * (w.q.f ? -1 : 1) || 1; },
  /* Reach: drag a hand and the arm follows (inverse kinematics, cyclic coordinate descent). */
  reach(rig, pose, part, grab, target) {
    const byId = new Map(rig.parts.map((x) => [x.id, x])), chain = [];
    for (let c = part; c && c.parent && chain.length < 3; c = byId.get(c.parent)) chain.push(c);
    if (!chain.length) return;
    for (let it = 0; it < 12; it++) {
      for (const j of chain) {
        const world = this.world(rig, pose), e = RigMath.apply(world.get(part.id).m, grab.x, grab.y), wj = world.get(j.id);
        const P = { x: wj.m[4], y: wj.m[5] };
        if (Math.hypot(e.x - P.x, e.y - P.y) < 1e-3) continue;
        const a = RigMath.wrap(Math.atan2(target.y - P.y, target.x - P.x) - Math.atan2(e.y - P.y, e.x - P.x));
        pose[j.id].r += a * 180 / Math.PI * this.spin(wj);
      }
      const e = RigMath.apply(this.world(rig, pose).get(part.id).m, grab.x, grab.y);
      if (Math.hypot(e.x - target.x, e.y - target.y) < 0.5) break;
    }
  },
  up(p) {
    if (BoneRig.drag) { BoneRig.move(p); BoneRig.up(); return; }
    const d = this.drag;
    if (!d) return;
    this.move(p);
    this.drag = null;
    if (d.moved) {
      Doc.pushChange(d.role === 'joint' ? 'Move joint' : d.role === 'place' ? 'Move part' : 'Pose character', d.before);
      this.changed();
    }
    this.refresh();
  },
  cancel() {
    BoneRig.cancel();
    const d = this.drag;
    this.drag = null;
    if (d && d.moved) Doc.restore(d.before);
  },

  /* ---------- on-canvas guides ---------- */
  overlay(o) {
    const layer = this.layer();
    if (!layer || Player.playing || !layer.visible) return;
    if (BoneRig.is(layer.rig)) { BoneRig.overlay(o, layer); return; }
    const rig = layer.rig, setup = this.s().mode === 'setup', pose = setup ? {} : this.poseAt(rig, Doc.fi);
    const world = this.world(rig, pose), scr = (x, y) => Stage.toScreen(x, y);
    o.save();
    o.lineCap = 'round';
    for (const part of rig.parts) {
      const w = world.get(part.id), par = part.parent && world.get(part.parent);
      if (!par) continue;
      const a = scr(par.m[4], par.m[5]), b = scr(w.m[4], w.m[5]);
      o.strokeStyle = 'rgba(255,255,255,.85)'; o.lineWidth = 4; o.beginPath(); o.moveTo(a.x, a.y); o.lineTo(b.x, b.y); o.stroke();
      o.strokeStyle = setup ? '#e08a00' : '#7a5cd6'; o.lineWidth = 2; o.stroke();
    }
    const sel = this.selPart(rig);
    if (sel) {
      const w = world.get(sel.id), im = this.img(sel, w.q), iw = im.c.width * im.k, ih = im.c.height * im.k;
      const pts = [[im.ox, im.oy], [im.ox + iw, im.oy], [im.ox + iw, im.oy + ih], [im.ox, im.oy + ih]].map(([x, y]) => { const q = RigMath.apply(w.m, x, y); return scr(q.x, q.y); });
      o.lineWidth = 1.5;
      const outline = () => { o.beginPath(); pts.forEach((q, i) => (i ? o.lineTo(q.x, q.y) : o.moveTo(q.x, q.y))); o.closePath(); o.stroke(); };
      o.setLineDash([]); o.strokeStyle = 'rgba(0,0,0,.6)'; outline();
      o.setLineDash([5, 4]); o.strokeStyle = '#fff'; outline();
      o.setLineDash([]);
    }
    for (const part of rig.parts) {
      const w = world.get(part.id), s = scr(w.m[4], w.m[5]), on = sel === part;
      o.beginPath(); o.arc(s.x, s.y, setup ? (on ? 8 : 6.5) : (on ? 6 : 4.5), 0, TAU);
      o.fillStyle = setup ? (on ? '#ffb020' : '#ffd27a') : (on ? '#b9a5ff' : '#fff');
      o.fill(); o.lineWidth = 1.5; o.strokeStyle = '#1a2030'; o.stroke();
    }
    o.restore();
  },

  /* ---------- tool settings panel ---------- */
  refresh() { if (Editor.optionsOpen && Tools.id === 'rig') OptionsBar.render(); },
  renderOptions(el) {
    const layer = this.layer(), s = this.s();
    const btn = (label, ic, fn, cls = '') => h('button', { class: 'btn small ' + cls, onclick: fn }, icon(ic), label);
    const makeRow = h('div', { class: 'setting-actions rig-make' },
      btn('Rig character…', 'figure', (e) => Rigger.pick(e.currentTarget)),
      btn('Characters…', 'folder', () => Characters.open()));
    if (!layer) {
      const others = this.rigLayers();
      el.append(h('p', { class: 'ruler-hint' }, 'Rigging lets you pose a character made of parts (head, body, arms...) instead of redrawing it. Pose it on a few frames and the frames in between are filled in for you.'));
      if (others.length) el.append(UI.field('Pose', UI.select({ options: [['', 'Pick a character…'], ...others.map((l) => [l.id, l.rig.name])], value: '',
        onChange: (v) => { const i = Doc.p.layers.findIndex((l) => l.id === v); if (i >= 0) Doc.go(Doc.fi, i); } })));
      el.append(makeRow, h('p', { class: 'ruler-hint' }, 'Tip: draw each body part (body, arms, legs...) on its own layer and put them in a group, then press Rig character and pick the group. The Character Rigger gives it bones.'));
      return;
    }
    if (BoneRig.is(layer.rig)) { BoneRig.renderOptions(el, layer); el.append(h('div', { class: 'rig-sep' }), makeRow); return; }
    const rig = layer.rig, part = this.selPart(rig);
    el.append(UI.seg({ options: [['pose', 'Pose'], ['setup', 'Set up joints']], value: s.mode, cls: 'labels rig-mode',
      onChange: (v) => { this.commitLive(); s.mode = v; Prefs.save(); Stage.dirty(); this.refresh(); } }));
    if (s.mode === 'setup') this.setupOptions(el, rig, part);
    else this.poseOptions(el, rig, part);
    el.append(h('div', { class: 'rig-sep' }), makeRow);
  },
  poseOptions(el, rig, part) {
    const s = this.s(), key = this.keyAt(rig), list = this.sorted(rig);
    const prev = list.filter((k) => k.i < Doc.fi).pop(), next = list.find((k) => k.i > Doc.fi);
    const status = key ? `Frame ${Doc.fi + 1} is a key pose.`
      : !list.length ? 'No key poses yet. Drag a part to pose it; that makes this frame a key pose.'
        : prev && next ? `Frame ${Doc.fi + 1} is filled in automatically (between key poses on frames ${prev.i + 1} and ${next.i + 1}).`
          : `Frame ${Doc.fi + 1} shows the ${prev ? 'last' : 'first'} key pose. Pose it here to add a key pose.`;
    el.append(h('p', { class: 'rig-status' + (key ? ' key' : '') }, h('i'), status));
    el.append(UI.field('Dragging a part', UI.select({ options: [['turn', 'Turns it at its joint'], ['reach', 'Pulls the arm or leg along (reach)'], ['move', 'Moves it']],
      value: s.drag, onChange: (v) => { s.drag = v; Prefs.save(); } })));
    if (part) {
      const q = this.poseAt(rig, Doc.fi)[part.id] || POSE0;
      const set = (fn) => { this.live('Pose character'); const k = this.editKey(rig); fn(k.pose[part.id]); this.changed(); };
      const slider = (label, min, max, value, fmt, fn) => {
        const sl = UI.slider({ label, min, max, value, fmt, onInput: (v) => set((pq) => fn(pq, v)) });
        $('input', sl).addEventListener('change', () => { this.commitLive(); this.refresh(); });
        return sl;
      };
      el.append(h('div', { class: 'rig-part-head' }, h('b', null, part.name), h('span', null, part.parent ? 'joined to ' + (rig.parts.find((x) => x.id === part.parent)?.name || '?') : 'whole character')));
      el.append(slider('Turn', -360, 360, Math.round(q.r), (v) => v + '°', (pq, v) => { pq.r = v; }),
        slider('Size', 10, 300, Math.round(q.s * 100), (v) => v + '%', (pq, v) => { pq.s = v / 100; }),
        slider('Bend', -180, 180, Math.round(q.b || 0), (v) => v + '°', (pq, v) => { pq.b = v; }));
      const row = h('div', { class: 'setting-actions' },
        UI.toggle({ label: 'Flip', value: !!q.f, onChange: (v) => { set((pq) => { pq.f = v; }); this.commitLive(); } }),
        h('button', { class: 'btn small', onclick: () => this.edit('Reset part', (r) => { const k = this.editKey(r); k.pose[part.id] = { ...POSE0 }; }) }, icon('refresh'), 'Reset part'));
      el.append(row);
      if (part.imgs.length > 1) {
        el.append(UI.field('Version', UI.select({ options: part.imgs.map((_, i) => [i, i ? 'Version ' + (i + 1) : 'Original']), value: q.v | 0,
          onChange: (v) => this.edit('Swap part', (r) => { this.editKey(r).pose[part.id].v = +v; }) })));
      }
    } else el.append(h('p', { class: 'ruler-hint' }, 'Click a part on the canvas to pick it. Hold Shift while dragging to move a part instead.'));
    el.append(h('div', { class: 'rig-sep' }));
    const keyRow = h('div', { class: 'setting-actions' });
    if (key) {
      keyRow.append(h('button', { class: 'btn small', onclick: () => this.edit('Remove key pose', (r) => { delete r.keys[Doc.frame.id]; }) }, icon('trash'), 'Remove key pose'));
    } else {
      keyRow.append(h('button', { class: 'btn small', onclick: () => this.edit('Key pose', (r) => { this.editKey(r); }) }, icon('plus'), 'Make this a key pose'));
    }
    keyRow.append(h('button', { class: 'btn small', onclick: () => { this.clip = JSON.parse(JSON.stringify(this.poseAt(rig, Doc.fi))); UI.toast('Pose copied'); this.refresh(); } }, icon('copy'), 'Copy pose'),
      h('button', { class: 'btn small', disabled: !this.clip, onclick: () => this.edit('Paste pose', (r) => { const k = this.editKey(r); for (const id in this.clip) if (k.pose[id]) k.pose[id] = { ...POSE0, ...this.clip[id] }; }) }, icon('paste'), 'Paste pose'),
      h('button', { class: 'btn small', onclick: () => this.edit('Reset pose', (r) => { const k = this.editKey(r); for (const id in k.pose) k.pose[id] = { ...POSE0 }; }) }, icon('refresh'), 'Reset pose'));
    el.append(keyRow);
    const ref = key ? { k: key } : prev;
    if (ref) {
      el.append(UI.field(key ? 'After this key pose' : 'Movement here', UI.select({ options: RIG_EASES, value: ref.k.ease || 'smooth',
        onChange: (v) => this.edit('Movement style', () => { ref.k.ease = v; }) })));
    }
  },
  setupOptions(el, rig, part) {
    el.append(h('p', { class: 'ruler-hint' }, 'Drag an orange dot to move a joint (where the part turns). Drag a part to move it into place. These changes apply to every frame.'));
    const name = h('input', { class: 'inp', value: rig.name, maxlength: 40, onchange: (e) => { const v = e.target.value.trim(); if (v) this.edit('Rename character', (r) => { r.name = v; this.layer().name = v; }); } });
    el.append(UI.field('Name', name));
    const list = h('div', { class: 'rig-parts' });
    rig.parts.map((pt, i) => ({ pt, i })).reverse().forEach(({ pt, i }) => {
      const parentSel = UI.select({ options: [['', 'Nothing (moves the whole character)'], ...rig.parts.filter((x) => x !== pt && !this.descendants(rig, pt.id).has(x.id)).map((x) => [x.id, x.name])],
        value: pt.parent || '', onChange: (v) => this.edit('Change joint', (r) => this.setParent(r, r.parts.find((x) => x.id === pt.id), v)) });
      parentSel.title = 'Joined to';
      const rename = async () => { const n = await UI.prompt('Rename part', pt.name); if (n) this.edit('Rename part', (r) => { r.parts.find((x) => x.id === pt.id).name = n; }); };
      const nameBtn = h('button', { class: 'rig-name', title: 'Pick (double-click, or touch and hold, to rename)', onclick: () => { this.sel = pt.id; Stage.dirtyOverlay(); this.refresh(); },
        ondblclick: rename }, h('b', null, pt.name), pt.imgs.length > 1 ? h('small', null, pt.imgs.length + ' versions') : null);
      UI.hold(nameBtn, rename);
      const row = h('div', { class: 'rig-row' + (pt.id === this.sel ? ' on' : '') },
        nameBtn,
        h('button', { class: 'ib', title: 'Bring forward', disabled: i === rig.parts.length - 1, onclick: () => this.edit('Reorder parts', (r) => { const [x] = r.parts.splice(i, 1); r.parts.splice(i + 1, 0, x); }) }, icon('arrow-up')),
        h('button', { class: 'ib', title: 'Send backward', disabled: i === 0, onclick: () => this.edit('Reorder parts', (r) => { const [x] = r.parts.splice(i, 1); r.parts.splice(i - 1, 0, x); }) }, icon('arrow-down')),
        h('button', { class: 'ib', title: 'Remove part', onclick: () => this.edit('Remove part', (r) => {
          const gone = r.parts.find((x) => x.id === pt.id);
          for (const ch of r.parts) if (ch.parent === pt.id) this.setParent(r, ch, gone.parent || '');
          r.parts = r.parts.filter((x) => x.id !== pt.id);
          if (this.sel === pt.id) this.sel = null;
        }) }, icon('trash')),
        h('label', { class: 'rig-join' }, h('span', null, 'joined to'), parentSel));
      list.append(row);
    });
    el.append(h('div', { class: 'fl' }, 'Parts (top first)'), list);
    el.append(h('div', { class: 'setting-actions' },
      h('button', { class: 'btn small', onclick: () => this.edit('Auto-connect joints', (r) => this.autoConnect(r)) }, icon('figure'), 'Guess joints again'),
      h('button', { class: 'btn small', onclick: () => this.layerPickDialog('Add a part', 'The layer’s drawing on this frame becomes a new part.', (piece) => this.addPieces(rig, [piece])) }, icon('plus'), 'Add part from layer…'),
      part ? h('button', { class: 'btn small', onclick: () => this.layerPickDialog(`Add a version of "${part.name}"`, 'Draw the other version (for example another mouth shape) on its own layer, where the part sits. In Pose mode you can swap versions on any frame.', (piece) => this.addVersion(rig, part, piece)) }, icon('duplicate'), 'Add version from layer…') : null,
      h('button', { class: 'btn small', onclick: () => { const l = Doc.p.layers.find((x) => x.rig === rig); if (l) Characters.saveLayer(l); } }, icon('download'), 'Save to Characters')));
  },
};

/* Characters saved before the Characters list (2026-12-06) were kept in their own database; Characters.moveOldOnes
   moves them over. Saving and adding go through Characters now. */
const RigLibrary = {
  db: null,
  open() {
    if (!this.db) this.db = new Promise((res, rej) => {
      const r = indexedDB.open('bipadipa-characters', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('chars', { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return this.db;
  },
  async run(mode, fn) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction('chars', mode), req = fn(t.objectStore('chars'));
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
    });
  },
  /* Where an old cut-out character (one layer with its part pictures) sits, as drawn. */
  oldBox(rig) {
    const world = Rig.world(rig, {}), boxes = rig.parts.map((p) => Rig.restBox(rig, p, world));
    const x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y));
    return { x: x0, y: y0, w: Math.max(...boxes.map((b) => b.x + b.w)) - x0, h: Math.max(...boxes.map((b) => b.y + b.h)) - y0 };
  },
};

Tools.def({
  id: 'rig', name: 'Rig (pose characters)', icon: 'figure', key: 'j',
  down(p) { Rig.down(p); }, move(p) { Rig.move(p); }, up(p) { Rig.up(p); },
  cancel() { Rig.cancel(); }, overlay(o) { Rig.overlay(o); },
});

Bus.on('project', () => { Rig.sel = null; Rig.pending = null; Rig.drag = null; });
for (const t of ['frame', 'layer', 'structure']) Bus.on(t, () => { if (!Rig.drag) Rig.refresh(); });
