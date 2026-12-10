'use strict';
/* A nine-pin drawing deformer. The cage is in layer pixels and pose offsets are fractions of
   its size. Keys use the same frame IDs and outgoing easing as Mega's peg and camera tracks. */
const MegaDeform = {
  channels: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [[`x${i}`, 0], [`y${i}`, 0]]).flat()),
  cache: new WeakMap(),
  guides: new WeakMap(),
  drag: null,

  editable(l) {
    return !!l && l.kind !== 'group' && !l.rig && !Doc.riggedGroupOf(l) && !l.locked && l.visible &&
      Doc.ancestors(l).every((g) => g.visible && !g.locked);
  },
  newTrack(l) {
    const { width, height } = Doc.p;
    const ink = Mega.bounds(l, Doc.fi) || { x: width / 4, y: height / 4, w: width / 2, h: height / 2 };
    const w = Math.max(ink.w * 1.16, width / 8), h = Math.max(ink.h * 1.16, height / 8);
    return { box: { x: ink.x + (ink.w - w) / 2, y: ink.y + (ink.h - h) / 2, w, h }, keys: {} };
  },
  guide(l) {
    if (l.deform) return l.deform;
    const last = this.guides.get(l);
    if (last?.rev === Doc.rev && last.fi === Doc.fi) return last.track;
    const track = this.newTrack(l);
    this.guides.set(l, { rev: Doc.rev, fi: Doc.fi, track });
    return track;
  },
  resize(l, scale, dx, dy) {
    const { box } = l.deform;
    l.deform = { ...l.deform, box: { x: box.x * scale + dx, y: box.y * scale + dy, w: box.w * scale, h: box.h * scale } };
  },
  value(l, fi, track) {
    return this.drag?.layer === l && this.drag.fi === fi && this.drag.pose ? this.drag.pose : Mega.valueAt(track, fi, this.channels);
  },
  setKey(l, fi, track, v, label) {
    const id = Mega.idOf(fi);
    const pose = Object.fromEntries(Object.keys(this.channels).map((c) => [c, v[c] || 0]));
    Doc.change(label, () => {
      l.deform = { ...track, keys: { ...track.keys, [id]: { e: 'smooth', ...track.keys[id], ...pose } } };
    });
  },

  pin(track, pose, i) {
    const { x, y, w, h } = track.box;
    return { x: x + w * (i % 3 / 2 + pose[`x${i}`]), y: y + h * (Math.floor(i / 3) / 2 + pose[`y${i}`]) };
  },
  /* Bilinear interpolation between pins. Extend the outer pins' displacement to the
     edge of the page so drawings outside the original cage remain visible. */
  displaced(track, pose, x, y) {
    const box = track.box;
    const gx = clamp((x - box.x) * 2 / box.w, 0, 2), gy = clamp((y - box.y) * 2 / box.h, 0, 2);
    const col = Math.min(1, Math.floor(gx)), row = Math.min(1, Math.floor(gy));
    const i = row * 3 + col, tx = gx - col, ty = gy - row;
    const blend = (c) => (pose[c + i] * (1 - tx) + pose[c + (i + 1)] * tx) * (1 - ty) +
      (pose[c + (i + 3)] * (1 - tx) + pose[c + (i + 4)] * tx) * ty;
    return { x, y, X: x + box.w * blend('x'), Y: y + box.h * blend('y') };
  },
  cuts(start, size, edge) {
    const steps = Array.from({ length: 5 }, (_, i) => start + size * i / 4).filter((n) => n > 0 && n < edge);
    return [0, ...steps, edge];
  },
  triangle(p, q, r) {
    const a = (q.X - p.X) / (q.x - p.x), b = (q.Y - p.Y) / (q.x - p.x);
    const c = (r.X - p.X) / (r.y - p.y), d = (r.Y - p.Y) / (r.y - p.y);
    const e = p.X - a * p.x - c * p.y, f = p.Y - b * p.x - d * p.y;
    return { p, q, r, a, b, c, d, e, f, det: a * d - b * c };
  },
  mesh(track, pose) {
    const { width, height } = Doc.p, { x, y, w, h } = track.box;
    const xs = this.cuts(x, w, width), ys = this.cuts(y, h, height);
    const points = ys.map((Y) => xs.map((X) => this.displaced(track, pose, X, Y)));
    const triangles = [];
    for (let i = 1; i < ys.length; i++) {
      for (let j = 1; j < xs.length; j++) {
        const tl = points[i - 1][j - 1], tr = points[i - 1][j], bl = points[i][j - 1], br = points[i][j];
        triangles.push(this.triangle(tl, tr, bl), this.triangle(br, bl, tr));
      }
    }
    return triangles;
  },
  state(l, fi) {
    const drag = this.drag?.layer === l && this.drag.fi === fi ? this.drag : null;
    const track = drag?.track || l.deform;
    if (!track) return null;
    const prev = this.cache.get(l), { width, height } = Doc.p;
    const preview = drag?.pose;
    if (prev?.track === track && prev.fi === fi && prev.rev === Doc.layersRev && prev.width === width &&
        prev.height === height && prev.preview === preview) return prev;
    const pose = this.value(l, fi, track), active = Object.keys(this.channels).some((k) => Math.abs(pose[k]) > 1e-6);
    const next = { track, fi, rev: Doc.layersRev, width, height, preview, pose, active };
    this.cache.set(l, next);
    return next;
  },
  active(l, fi) { return !!this.state(l, fi)?.active; },
  triangles(state) { return state.mesh || (state.mesh = this.mesh(state.track, state.pose)); },

  /* Use the same triangles for display and for converting drawing and pointer coordinates. */
  map(l, fi, x, y, inverse = false) {
    const state = this.state(l, fi);
    if (!state?.active) return null;
    const triangles = this.triangles(state);
    for (let i = triangles.length - 1; i >= 0; i--) {
      const { p, q, r, a, b, c, d, e, f, det } = triangles[i];
      if (Math.abs(det) < 1e-6) continue;
      const u = inverse ? (d * (x - e) - c * (y - f)) / det : x;
      const v = inverse ? (a * (y - f) - b * (x - e)) / det : y;
      const tx = (u - p.x) / (q.x - p.x), ty = (v - p.y) / (r.y - p.y);
      if (tx >= -1e-6 && ty >= -1e-6 && tx + ty <= 1 + 1e-6) {
        return inverse ? { x: u, y: v } : { x: a * u + c * v + e, y: b * u + d * v + f };
      }
    }
    return null;
  },
  drawMesh(ctx, src, state) {
    if (typeof MeshDraw === 'undefined' || !MeshDraw.ensure(src.width, src.height)) return false;
    if (!state.piece) {
      const triangles = this.triangles(state).filter((t) => Math.abs(t.det) >= 1e-6);
      const vertices = triangles.flatMap(({ p, q, r }) => [p, q, r]);
      state.piece = {
        pos: Float32Array.from(vertices.flatMap(({ X, Y }) => [X, Y])),
        uv: Float32Array.from(vertices.flatMap(({ x, y }) => [x / src.width, y / src.height])),
        idx: Uint16Array.from(vertices, (_, i) => i), colors: new Float32Array(vertices.length * 3), wVer: 0,
        triInk: new Uint8Array(triangles.length).fill(1), tw: src.width, th: src.height,
      };
    }
    const piece = state.piece;
    piece.tex = src;
    try { MeshDraw.render(ctx, [piece], src.width, src.height); }
    finally { MeshDraw.free(piece); piece.tex = null; }
    return true;
  },
  /* The CPU fallback samples by destination pixel center so adjacent triangles share an edge
     exactly, including for translucent ink. Keep flat pixels on a fast path. */
  drawMesh2D(ctx, src, state) {
    const { width, height } = src;
    const ink = src.getContext('2d').getImageData(0, 0, width, height).data;
    const image = ctx.createImageData(width, height), pixels = image.data;
    const colors = new Uint32Array(ink.buffer), out = new Uint32Array(pixels.buffer);
    const sample = (x, y, at) => {
      x = clamp(x - .5, 0, width - 1); y = clamp(y - .5, 0, height - 1);
      const u = Math.floor(x), v = Math.floor(y), first = v * width + u;
      const right = u + 1 < width ? 1 : 0, below = v + 1 < height ? width : 0;
      const value = colors[first];
      if (value === colors[first + right] && value === colors[first + below] && value === colors[first + right + below]) {
        out[at] = value;
        return;
      }
      const dx = x - u, dy = y - v;
      const a = first * 4, b = (first + right) * 4, c = (first + below) * 4, d = (first + below + right) * 4;
      const A = ink[a + 3] * (1 - dx) * (1 - dy), B = ink[b + 3] * dx * (1 - dy);
      const C = ink[c + 3] * (1 - dx) * dy, D = ink[d + 3] * dx * dy;
      const alpha = A + B + C + D, p = at * 4;
      for (let k = 0; k < 3; k++) pixels[p + k] = alpha ? (A * ink[a + k] + B * ink[b + k] + C * ink[c + k] + D * ink[d + k]) / alpha : 0;
      pixels[p + 3] = alpha;
    };
    for (const { p, q, r, a, b, c, d, e, f, det } of this.triangles(state)) {
      if (Math.abs(det) < 1e-6) continue;
      const x0 = Math.max(0, Math.floor(Math.min(p.X, q.X, r.X))), x1 = Math.min(width, Math.ceil(Math.max(p.X, q.X, r.X)));
      const y0 = Math.max(0, Math.floor(Math.min(p.Y, q.Y, r.Y))), y1 = Math.min(height, Math.ceil(Math.max(p.Y, q.Y, r.Y)));
      const sx = q.x - p.x, sy = r.y - p.y, du = d / det, dv = -b / det;
      for (let y = y0; y < y1; y++) {
        const yy = y + .5 - f, xx = x0 + .5 - e;
        let u = (d * xx - c * yy) / det, v = (a * yy - b * xx) / det;
        for (let x = x0; x < x1; x++, u += du, v += dv) {
          const tx = (u - p.x) / sx, ty = (v - p.y) / sy;
          if (tx >= -1e-6 && ty >= -1e-6 && tx + ty <= 1 + 1e-6) sample(u, v, y * width + x);
        }
      }
    }
    ctx.putImageData(image, 0, 0);
  },
  warp(src, l, fi) {
    const state = this.state(l, fi);
    if (!state?.active) return src;
    const out = MegaFx.take(), ctx = out.getContext('2d');
    if (!this.drawMesh(ctx, src, state)) this.drawMesh2D(ctx, src, state);
    return out;
  },

  screenPins(l, track, pose) {
    const matrix = Mega.matrix(l, Doc.fi, Mega.stageCam());
    return Array.from({ length: 9 }, (_, i) => {
      const p = this.pin(track, pose, i);
      const q = matrix ? matrix.transformPoint(new DOMPoint(p.x, p.y)) : p;
      return Stage.toScreen(q.x, q.y);
    });
  },
  down(p) {
    const l = Doc.layer;
    if (!this.editable(l)) { UI.toast('Select an unlocked drawing layer outside a character rig.'); return; }
    const fi = Doc.fi, track = this.guide(l), pose = this.value(l, fi, track);
    let pin = -1, dist = p.type === 'mouse' ? 14 : 23;
    this.screenPins(l, track, pose).forEach((q, i) => {
      const d = Math.hypot(q.x - p.sx, q.y - p.sy);
      if (d < dist) { dist = d; pin = i; }
    });
    if (pin < 0) return;
    const matrix = Mega.matrix(l, fi, Mega.stageCam())?.inverse();
    const start = matrix ? matrix.transformPoint(new DOMPoint(p.x, p.y)) : p;
    this.drag = { layer: l, fi, track, pin, pose0: pose, start, matrix, sx: p.sx, sy: p.sy };
    Stage.dirtyOverlay();
  },
  move(p) {
    const d = this.drag;
    if (!d || (!d.pose && Math.hypot(d.sx - p.sx, d.sy - p.sy) < 3)) return;
    const current = d.matrix ? d.matrix.transformPoint(new DOMPoint(p.x, p.y)) : p;
    const x = `x${d.pin}`, y = `y${d.pin}`;
    d.pose = { ...d.pose0,
      [x]: clamp(d.pose0[x] + (current.x - d.start.x) / d.track.box.w, -1, 1),
      [y]: clamp(d.pose0[y] + (current.y - d.start.y) / d.track.box.h, -1, 1),
    };
    Stage.dirty();
  },
  overlay(ctx) {
    const l = Doc.layer;
    if (!this.editable(l)) return;
    const track = this.drag?.track || this.guide(l);
    const pts = this.screenPins(l, track, this.value(l, Doc.fi, track));
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      ctx.moveTo(pts[i].x, pts[i].y); ctx.lineTo(pts[i + 3].x, pts[i + 3].y); ctx.lineTo(pts[i + 6].x, pts[i + 6].y);
      ctx.moveTo(pts[i * 3].x, pts[i * 3].y); ctx.lineTo(pts[i * 3 + 1].x, pts[i * 3 + 1].y); ctx.lineTo(pts[i * 3 + 2].x, pts[i * 3 + 2].y);
    }
    ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.stroke();
    ctx.lineWidth = 1.5; ctx.strokeStyle = '#5eead4'; ctx.stroke();
    pts.forEach(({ x, y }, i) => {
      ctx.beginPath(); ctx.arc(x, y, 7, 0, TAU);
      ctx.fillStyle = i === this.drag?.pin ? '#ffbc6b' : '#5eead4'; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = '#102728'; ctx.stroke();
    });
    ctx.restore();
  },

  body(l) {
    if (!this.editable(l)) return MegaPanel.note('Pick a visible, unlocked drawing layer outside a character rig.');
    const track = l.deform, fi = Doc.fi, id = Mega.idOf(fi);
    const btn = (label, fn, disabled = false) => h('button', { class: 'btn', onclick: fn, disabled }, label);
    const tool = MegaPanel.big('grid', 'Edit mesh on drawing', () => MegaPanel.pickTool('deform'), Tools.id === 'deform');
    if (!track) return h('div', { class: 'mg-col' },
      MegaPanel.note('Add a nine-point mesh and drag its pins to bend or stretch this drawing layer.'),
      btn('Add mesh', () => {
        Doc.change('Add mesh deformer', () => { l.deform = this.newTrack(l); });
        if (Tools.id !== 'deform') MegaPanel.pickTool('deform');
      }),
      Tools.id === 'deform' ? MegaPanel.note('Dragging a pin also adds the mesh and sets its first pose.') : null);
    const keys = Mega.keyList(track), here = !!track.keys[id];
    const from = keys.filter((key) => key.i <= fi).at(-1);
    return h('div', { class: 'mg-col' }, tool,
      MegaPanel.note(here ? `Mesh key on frame ${fi + 1}.` : 'Drag a pin to key a pose. Move to another frame to animate it.'),
      keys.length ? h('div', { class: 'mp-keys', 'aria-label': 'Mesh keys' }, ...keys.map((key) =>
        h('button', { class: 'mp-key' + (key.i === fi ? ' on' : ''), 'aria-label': `Go to mesh key on frame ${key.i + 1}`,
          onclick: () => { Player.stop(); Doc.go(key.i); } }, h('i', { class: 'mp-dia' }), String(key.i + 1)))) : null,
      h('div', { class: 'mg-row' },
        btn('Key pose', () => this.setKey(l, fi, track, this.value(l, fi, track), 'Key mesh pose'), here),
        btn('Straighten here', () => this.setKey(l, fi, track, this.channels, 'Straighten mesh'), !this.active(l, fi)),
        btn('Remove key', () => Doc.change('Remove mesh key', () => {
          const keys = { ...track.keys }; delete keys[id]; l.deform = { ...track, keys };
        }), !here)),
      from && keys.some((key) => key.i > from.i) ? UI.field(`Ease after frame ${from.i + 1}`, UI.select({
        options: Ease.NAMES, value: from.k.e || 'smooth', onChange: (e) => {
          const id = Mega.idOf(from.i);
          Doc.change('Mesh easing', () => { l.deform = { ...track, keys: { ...track.keys, [id]: { ...from.k, e } } }; });
        },
      })) : null,
      btn('Remove mesh', () => Doc.change('Remove mesh deformer', () => { delete l.deform; })));
  },
};

Tools.def({
  id: 'deform', name: 'Mesh deformer', icon: 'grid', hidden: true, mega: true, docSpace: true, touchEdits: true,
  down(p) { if (Mega.on()) MegaDeform.down(p); },
  move(p) { MegaDeform.move(p); },
  up() {
    const d = MegaDeform.drag;
    MegaDeform.drag = null;
    if (d?.pose) MegaDeform.setKey(d.layer, d.fi, d.track, d.pose, 'Deform drawing');
    else if (d) Stage.dirtyOverlay();
  },
  cancel() {
    if (!MegaDeform.drag) return;
    MegaDeform.drag = null;
    Stage.dirty();
  },
  overlay(ctx) { if (Mega.on() && Doc.p) MegaDeform.overlay(ctx); },
});
