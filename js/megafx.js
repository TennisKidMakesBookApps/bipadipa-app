'use strict';
/* Mega Studio effects (Luke, 2026-12-09), drawn by Render.drawLayers through MegaFx.drawLayer:
   - layer.fx = { glow, blur, shadow, tone, grad, mask, outline }: each { on, ...settings }. tone = light and shade
     (a lit edge and a shaded edge, from a light direction), grad = gradient colour over the drawing, mask = show only
     where the layer below has drawing (invert: only where it has none).
   - layer.particles = { type, amount, size, speed, wind, color, seed }: rain, snow, sparks, bubbles, leaves, stars,
     made fresh for every frame (the same every time you play it).
   - bending (peg value b): the drawing bends along the line from its pivot to its far end (a curve deformer).
   Also the light table (Prefs.d.lightTable: other layers faded on the stage) and shift-and-trace (the Trace tool drags,
   turns and sizes the onion skin; MegaFx.trace = { x, y, r, s }, not saved). */
const MegaFx = {
  pool: [],
  trace: null,

  FX: {
    glow: { name: 'Glow', d: { color: '#fff59d', size: 24, amt: 1 } },
    blur: { name: 'Blur', d: { size: 6 } },
    shadow: { name: 'Drop shadow', d: { color: '#000000', x: 14, y: 14, soft: 10, op: 0.45 } },
    tone: { name: 'Light and shade', d: { angle: -45, dist: 14, shade: '#1e1b4b', shadeOp: 0.35, light: '#ffffff', lightOp: 0.4 } },
    grad: { name: 'Gradient colour', d: { c1: '#ff5ea8', c2: '#5b8cff', angle: 90, op: 1 } },
    outline: { name: 'Outline', d: { color: '#ffffff', size: 6 } },
    mask: { name: 'Mask (only inside the layer below)', d: { invert: false } },
  },
  PARTICLES: [['rain', 'Rain'], ['snow', 'Snow'], ['sparks', 'Sparks'], ['bubbles', 'Bubbles'], ['leaves', 'Leaves'], ['stars', 'Stars']],

  /* Anything to do here for this layer on frame fi? */
  special(l, fi) {
    if (l.particles) return true;
    if (l.fx) for (const k in l.fx) if (l.fx[k] && l.fx[k].on) return true;
    const v = (l.peg || (Mega.preview && Mega.preview.owner === l)) && Mega.pegAt(l, fi);
    return !!(v && v.b);
  },
  /* a doc-sized scratch canvas (several can be in use at once) */
  take() {
    const p = Doc.p;
    let c = this.pool.pop();
    if (!c || c.width !== p.width || c.height !== p.height) c = createCanvas(p.width, p.height);
    const x = c.getContext('2d');
    x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.globalCompositeOperation = 'source-over'; x.filter = 'none';
    x.clearRect(0, 0, c.width, c.height);
    return c;
  },
  give(...cs) { for (const c of cs) if (c && this.pool.length < 8) this.pool.push(c); },

  /* Draw layer l (its drawing comes from draw(ctx)) with its particles, bend and effects. ctx is already moved by the
     layer's pegs / camera and has its opacity and blend set. */
  drawLayer(ctx, l, frame, fi, draw, opts) {
    const T = this.take(), tx = T.getContext('2d');
    draw(tx);
    if (l.particles) this.particles(tx, l.particles, fi);
    const v = Mega.pegAt(l, fi);
    let src = T;
    if (v && v.b) { src = this.bend(T, l, v.b); }
    const fx = l.fx || {}, used = [];
    const on = (k) => fx[k] && fx[k].on;
    if (on('mask')) this.mask(src, l, frame, fi, fx.mask, opts);
    if (on('grad')) this.gradient(src, fx.grad);
    if (on('tone')) this.tone(src, fx.tone, used);
    if (on('blur')) { const b = this.blurred(src, fx.blur.size); const x = src.getContext('2d'); x.clearRect(0, 0, src.width, src.height); x.drawImage(b, 0, 0); used.push(b); }
    // behind the drawing: shadow, outline, glow
    if (on('shadow')) { const s = this.tinted(this.blurred(src, fx.shadow.soft, used), fx.shadow.color, used); const a = ctx.globalAlpha; ctx.globalAlpha = a * fx.shadow.op; ctx.drawImage(s, fx.shadow.x, fx.shadow.y); ctx.globalAlpha = a; }
    if (on('outline')) { const o = this.grow(src, fx.outline.size, fx.outline.color, used); ctx.drawImage(o, 0, 0); }
    ctx.drawImage(src, 0, 0);
    if (on('glow')) {
      const g = this.tinted(this.blurred(src, fx.glow.size, used), fx.glow.color, used), op = ctx.globalCompositeOperation, a = ctx.globalAlpha;
      ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = a * clamp(fx.glow.amt, 0, 2) * 0.8;
      ctx.drawImage(g, 0, 0); if (fx.glow.amt > 1) ctx.drawImage(g, 0, 0);
      ctx.globalCompositeOperation = op; ctx.globalAlpha = a;
    }
    this.give(T, ...used, src !== T ? src : null);
  },

  /* ---------- helpers ---------- */
  canFilter() {
    if (this._cf === undefined) { const x = createCanvas(2, 2).getContext('2d'); x.filter = 'blur(2px)'; this._cf = x.filter === 'blur(2px)'; }
    return this._cf;
  },
  blurred(src, r, used) {
    const out = this.take(), x = out.getContext('2d');
    r = Math.max(0, +r || 0);
    if (r < 0.5) { x.drawImage(src, 0, 0); }
    else if (this.canFilter()) { x.filter = `blur(${r}px)`; x.drawImage(src, 0, 0); x.filter = 'none'; }
    else { // no canvas filter (older Safari): shrink and stretch back, twice
      const k = Math.max(1, r / 2), w = Math.max(1, Math.round(src.width / k)), hh = Math.max(1, Math.round(src.height / k));
      const s = createCanvas(w, hh), sx = s.getContext('2d');
      sx.imageSmoothingEnabled = true; sx.drawImage(src, 0, 0, w, hh);
      const s2 = createCanvas(Math.max(1, w >> 1), Math.max(1, hh >> 1)); s2.getContext('2d').drawImage(s, 0, 0, s2.width, s2.height);
      x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high'; x.drawImage(s2, 0, 0, src.width, src.height);
    }
    if (used) used.push(out);
    return out;
  },
  tinted(src, color, used) {
    const x = src.getContext('2d');
    x.save(); x.globalCompositeOperation = 'source-in'; x.fillStyle = color; x.fillRect(0, 0, src.width, src.height); x.restore();
    return src;
  },
  /* the drawing grown by r pixels all round, in one colour (an outline behind it) */
  grow(src, r, color, used) {
    const out = this.take(), x = out.getContext('2d'), n = Math.max(8, Math.ceil(r * 1.5));
    for (let k = 0; k < n; k++) { const a = k / n * TAU; x.drawImage(src, Math.cos(a) * r, Math.sin(a) * r); }
    x.drawImage(src, 0, 0);
    used.push(out);
    return this.tinted(out, color);
  },
  gradient(src, g) {
    const p = Doc.p, x = src.getContext('2d'), a = (g.angle || 0) * Math.PI / 180, cx = p.width / 2, cy = p.height / 2;
    const L = (Math.abs(Math.cos(a)) * p.width + Math.abs(Math.sin(a)) * p.height) / 2;
    const gr = x.createLinearGradient(cx - Math.cos(a) * L, cy - Math.sin(a) * L, cx + Math.cos(a) * L, cy + Math.sin(a) * L);
    gr.addColorStop(0, g.c1); gr.addColorStop(1, g.c2);
    x.save(); x.globalCompositeOperation = 'source-atop'; x.globalAlpha = clamp(g.op ?? 1, 0, 1); x.fillStyle = gr; x.fillRect(0, 0, p.width, p.height); x.restore();
  },
  /* light and shade: the edge facing the light gets lighter, the edge away from it darker */
  tone(src, t, used) {
    const a = (t.angle || 0) * Math.PI / 180, dx = Math.cos(a) * t.dist, dy = Math.sin(a) * t.dist, x = src.getContext('2d');
    for (const [sx, sy, color, op] of [[dx, dy, t.shade, t.shadeOp], [-dx, -dy, t.light, t.lightOp]]) {
      const m = this.take(), mx = m.getContext('2d');
      mx.drawImage(src, 0, 0);
      mx.globalCompositeOperation = 'destination-out'; mx.drawImage(src, sx, sy);
      mx.globalCompositeOperation = 'source-in'; mx.fillStyle = color; mx.fillRect(0, 0, m.width, m.height);
      const s = this.blurred(m, Math.max(1, t.dist / 5), used);
      x.save(); x.globalCompositeOperation = 'source-atop'; x.globalAlpha = clamp(op, 0, 1); x.drawImage(s, 0, 0); x.restore();
      used.push(m);
    }
  },
  /* keep only what is over (or, inverted, not over) the drawing of the layer just below, in the same group */
  mask(src, l, frame, fi, m, opts) {
    const p = Doc.p, i = p.layers.indexOf(l);
    let below = null;
    for (let k = i - 1; k >= 0; k--) { const b = p.layers[k]; if (b.parent === l.parent && b.kind !== 'group') { below = b; break; } if (b.kind === 'group' && b.parent === l.parent) { below = b; break; } }
    const x = src.getContext('2d');
    if (!below) { if (!m.invert) x.clearRect(0, 0, src.width, src.height); return; }
    const B = this.take(), bx = B.getContext('2d');
    const cam = opts && opts.cam, Ml = Mega.matrix(l, fi, cam), Mb = Mega.matrix(below, fi, cam);
    const M = (Ml ? Ml.inverse() : new DOMMatrix()).multiply(Mb || new DOMMatrix());
    bx.setTransform(M.a, M.b, M.c, M.d, M.e, M.f);
    if (below.kind === 'group') Render.drawLayers(bx, frame, null, below, { fi });
    else Render.drawCell(bx, Doc.riggedGroupOf(below) ? Doc.shownCell(frame, below) : frame.cells[below.id]);
    x.save(); x.globalCompositeOperation = m.invert ? 'destination-out' : 'destination-in'; x.drawImage(B, 0, 0); x.restore();
    this.give(B);
  },
  /* Bend the drawing by b degrees along the line from the pivot to its far end (spread evenly along it). */
  bend(T, l, b) {
    const peg = l.peg || (Mega.preview && Mega.preview.track);
    if (!peg) return T;
    const bb = trimBounds(T);
    if (!bb) return T;
    const px = peg.px, py = peg.py;
    // the far end: the corner of the drawing farthest from the pivot gives the direction to bend along
    let far = null, fd = -1;
    for (const [x, y] of [[bb.x, bb.y], [bb.x + bb.w, bb.y], [bb.x, bb.y + bb.h], [bb.x + bb.w, bb.y + bb.h], [bb.x + bb.w / 2, bb.y], [bb.x + bb.w / 2, bb.y + bb.h], [bb.x, bb.y + bb.h / 2], [bb.x + bb.w, bb.y + bb.h / 2]]) {
      const d = Math.hypot(x - px, y - py); if (d > fd) { fd = d; far = { x, y }; }
    }
    const L = fd;
    if (L < 4) return T;
    const ax = Math.atan2(far.y - py, far.x - px), B = b * Math.PI / 180, N = 40, ds = L / N, half = Math.hypot(bb.w, bb.h) + 4;
    const out = this.take(), x = out.getContext('2d');
    // behind the pivot: as it is
    x.save(); x.translate(px, py); x.rotate(ax); x.beginPath(); x.rect(-half * 2, -half * 2, half * 2, half * 4); x.clip(); x.rotate(-ax); x.translate(-px, -py); x.drawImage(T, 0, 0); x.restore();
    // along the line: slice k turns by B*k/N around the end of slice k-1
    let sx = 0, sy = 0, th = 0;
    for (let k = 0; k < N; k++) {
      x.save();
      x.translate(px, py); x.rotate(ax);
      x.translate(sx, sy); x.rotate(th);
      x.beginPath(); x.rect(-0.75, -half, ds + 1.5, half * 2); x.clip();
      x.translate(-k * ds, 0);
      x.rotate(-ax); x.translate(-px, -py);
      x.drawImage(T, 0, 0);
      x.restore();
      sx += Math.cos(th) * ds; sy += Math.sin(th) * ds;
      th = B * (k + 1) / N;
    }
    // past the far end (a little ink beyond the box): follows the last slice
    x.save(); x.translate(px, py); x.rotate(ax); x.translate(sx, sy); x.rotate(th);
    x.beginPath(); x.rect(0, -half, half, half * 2); x.clip(); x.translate(-L, 0); x.rotate(-ax); x.translate(-px, -py); x.drawImage(T, 0, 0); x.restore();
    return out;
  },

  /* ---------- particles ---------- */
  rand(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; }; },
  particles(x, q, fi) {
    const p = Doc.p, W = p.width, H = p.height, R = this.rand((q.seed || 7) * 9973), n = Math.round(clamp(q.amount ?? 120, 0, 2000));
    const size = (q.size ?? 1) * Math.max(W, H) / 1000, speed = q.speed ?? 1, wind = q.wind ?? 0, color = q.color || '#ffffff', t = fi;
    x.save();
    x.fillStyle = color; x.strokeStyle = color; x.lineCap = 'round';
    for (let k = 0; k < n; k++) {
      const r1 = R(), r2 = R(), r3 = R(), r4 = R(), depth = 0.4 + r3 * 0.9;
      const wrap = (v, m) => ((v % m) + m) % m;
      if (q.type === 'rain') {
        const vy = (H * 0.09 + r4 * H * 0.04) * speed * depth, X = wrap(r1 * W + wind * vy * 0.4 * t + t * 0, W), Y = wrap(r2 * H + vy * t, H + 80) - 40;
        x.globalAlpha = 0.35 + 0.5 * depth; x.lineWidth = 1.6 * size * depth;
        x.beginPath(); x.moveTo(X, Y); x.lineTo(X + wind * 6 * size, Y + 26 * size * depth); x.stroke();
      } else if (q.type === 'snow') {
        const vy = (H * 0.006 + r4 * H * 0.006) * speed * depth, Y = wrap(r2 * H + vy * t, H + 40) - 20;
        const X = wrap(r1 * W + Math.sin(t * 0.15 + k) * 18 * size + wind * vy * t * 0.6, W);
        x.globalAlpha = 0.55 + 0.4 * depth; x.beginPath(); x.arc(X, Y, (2 + r3 * 4) * size, 0, TAU); x.fill();
      } else if (q.type === 'bubbles') {
        const vy = (H * 0.008 + r4 * H * 0.01) * speed, Y = wrap(r2 * H - vy * t, H + 80) - 40, X = r1 * W + Math.sin(t * 0.2 + k * 3) * 14 * size + wind * t;
        x.globalAlpha = 0.7; x.lineWidth = 2 * size; x.beginPath(); x.arc(X, Y, (5 + r3 * 14) * size, 0, TAU); x.stroke();
        x.globalAlpha = 0.5; x.beginPath(); x.arc(X - 3 * size, Y - 3 * size, 2 * size, 0, TAU); x.fill();
      } else if (q.type === 'leaves') {
        const vy = (H * 0.006 + r4 * H * 0.008) * speed, Y = wrap(r2 * H + vy * t, H + 60) - 30, X = wrap(r1 * W + Math.sin(t * 0.12 + k) * 40 * size + wind * vy * t, W);
        x.save(); x.translate(X, Y); x.rotate(t * 0.15 * (r3 - 0.5) * 4 + k); x.globalAlpha = 0.9;
        x.beginPath(); x.ellipse(0, 0, 9 * size, 4 * size, 0, 0, TAU); x.fill(); x.restore();
      } else if (q.type === 'stars') {
        const tw = 0.5 + 0.5 * Math.sin(t * (0.3 + r4) + k), X = r1 * W, Y = r2 * H, s = (1.5 + r3 * 3) * size * (0.6 + tw * 0.6);
        x.globalAlpha = 0.3 + 0.7 * tw; x.beginPath();
        for (let j = 0; j < 8; j++) { const a = j * Math.PI / 4, rr = j % 2 ? s * 0.35 : s * 1.6; x.lineTo(X + Math.cos(a) * rr, Y + Math.sin(a) * rr); }
        x.closePath(); x.fill();
      } else { // sparks: shoot out from the middle and fade, a new burst every 24 frames
        const life = 24, age = (t + Math.floor(r4 * life)) % life, a = r1 * TAU, sp = (4 + r2 * 10) * speed * size;
        const X = W * (0.35 + 0.3 * R()) * 0 + W / 2 + Math.cos(a) * sp * age + wind * age * age * 0.3, Y = H / 2 + Math.sin(a) * sp * age + age * age * 0.35 * size;
        x.globalAlpha = Math.max(0, 1 - age / life); x.lineWidth = 2.5 * size;
        x.beginPath(); x.moveTo(X, Y); x.lineTo(X - Math.cos(a) * sp * 1.4, Y - Math.sin(a) * sp * 1.4); x.stroke();
      }
    }
    x.restore();
  },

  /* ---------- pop-ups ---------- */
  setLayer(l, label, fn) { Doc.change(label, () => fn(l)); },
  effectsPopover(anchor) {
    const l = Doc.layer;
    if (!l || l.kind === 'group') { UI.toast('Pick a drawing layer for effects (open the group and pick one of its layers)'); return; }
    const body = h('div', { class: 'mg-pop mg-fx' }, h('div', { class: 'section-t' }, 'Effects: ' + l.name));
    const fxOf = () => l.fx || {};
    const undo = Mega.liveUndo();
    const change = (k, patch, label = 'Effect') => {
      undo.flush();
      const cur = { ...this.FX[k].d, ...(fxOf()[k] || {}), ...patch };
      this.setLayer(l, label, (L) => { L.fx = { ...fxOf(), [k]: cur }; });
      undo.reset();
    };
    // sliders change the look live; one undo step for them when the pop-up closes (or before the next switch)
    const live = (k, key) => (v) => { l.fx = { ...fxOf(), [k]: { ...this.FX[k].d, ...(fxOf()[k] || {}), [key]: v } }; undo.mark(); Doc.markDirty(); Stage.dirty(); };
    const settings = {
      glow: (s) => [color('Colour', s.color, (v) => change('glow', { color: v })), UI.slider({ label: 'Size', min: 2, max: 120, value: s.size, onInput: live('glow', 'size') }), UI.slider({ label: 'Strength', min: 10, max: 200, value: Math.round(s.amt * 100), fmt: (v) => v + '%', onInput: (v) => live('glow', 'amt')(v / 100) })],
      blur: (s) => [UI.slider({ label: 'Amount', min: 1, max: 60, value: s.size, onInput: live('blur', 'size') })],
      shadow: (s) => [color('Colour', s.color, (v) => change('shadow', { color: v })), UI.slider({ label: 'Across', min: -80, max: 80, value: s.x, onInput: live('shadow', 'x') }), UI.slider({ label: 'Down', min: -80, max: 80, value: s.y, onInput: live('shadow', 'y') }), UI.slider({ label: 'Soft', min: 0, max: 60, value: s.soft, onInput: live('shadow', 'soft') }), UI.slider({ label: 'Strength', min: 5, max: 100, value: Math.round(s.op * 100), fmt: (v) => v + '%', onInput: (v) => live('shadow', 'op')(v / 100) })],
      tone: (s) => [UI.slider({ label: 'Light from', min: -180, max: 180, step: 5, value: s.angle, fmt: (v) => v + '°', onInput: live('tone', 'angle') }), UI.slider({ label: 'Width', min: 2, max: 80, value: s.dist, onInput: live('tone', 'dist') }),
        color('Shade', s.shade, (v) => change('tone', { shade: v })), UI.slider({ label: 'Shade', min: 0, max: 100, value: Math.round(s.shadeOp * 100), fmt: (v) => v + '%', onInput: (v) => live('tone', 'shadeOp')(v / 100) }),
        color('Light', s.light, (v) => change('tone', { light: v })), UI.slider({ label: 'Light', min: 0, max: 100, value: Math.round(s.lightOp * 100), fmt: (v) => v + '%', onInput: (v) => live('tone', 'lightOp')(v / 100) })],
      grad: (s) => [color('From', s.c1, (v) => change('grad', { c1: v })), color('To', s.c2, (v) => change('grad', { c2: v })), UI.slider({ label: 'Direction', min: 0, max: 360, step: 5, value: s.angle, fmt: (v) => v + '°', onInput: live('grad', 'angle') }), UI.slider({ label: 'Strength', min: 5, max: 100, value: Math.round(s.op * 100), fmt: (v) => v + '%', onInput: (v) => live('grad', 'op')(v / 100) })],
      outline: (s) => [color('Colour', s.color, (v) => change('outline', { color: v })), UI.slider({ label: 'Thickness', min: 1, max: 40, value: s.size, onInput: live('outline', 'size') })],
      mask: (s) => [UI.toggle({ label: 'Only OUTSIDE the layer below', value: !!s.invert, onChange: (v) => change('mask', { invert: v }) })],
    };
    function color(label, value, set) {
      const inp = h('input', { type: 'color', value: Color.norm ? Color.norm(value) : value, class: 'mg-color' });
      inp.addEventListener('change', () => set(inp.value));
      return h('label', { class: 'mg-crow' }, h('span', null, label), inp);
    }
    const list = h('div', { class: 'mg-fxlist' });
    const fill = () => {
      list.replaceChildren(...Object.keys(this.FX).map((k) => {
        const s = { ...this.FX[k].d, ...(fxOf()[k] || {}) }, on = !!(fxOf()[k] && fxOf()[k].on);
        const row = h('div', { class: 'mg-fx-row' + (on ? ' on' : '') },
          UI.toggle({ label: this.FX[k].name, value: on, onChange: (v) => { change(k, { on: v }, v ? 'Add effect' : 'Remove effect'); fill(); } }));
        if (on) row.append(h('div', { class: 'mg-fx-set' }, ...settings[k](s)));
        return row;
      }));
    };
    fill();
    body.append(list);
    UI.popover(anchor, body, '', () => undo.flush('Effect settings'));
  },
  particlesPopover(anchor) {
    const l = Doc.layer;
    if (!l || l.kind === 'group') { UI.toast('Pick a drawing layer for particles (a new empty layer is best)'); return; }
    const q = l.particles;
    const body = h('div', { class: 'mg-pop' }, h('div', { class: 'section-t' }, 'Particles: ' + l.name));
    const undo = Mega.liveUndo();
    const set = (patch, label = 'Particles') => { undo.flush(); Doc.change(label, () => { l.particles = patch ? { ...(l.particles || { type: 'snow', amount: 150, size: 1, speed: 1, wind: 0, color: '#ffffff', seed: 1 + Math.floor(Math.random() * 999) }), ...patch } : undefined; if (!l.particles) delete l.particles; }); undo.reset(); };
    const live = (key, k = 1) => (v) => { l.particles = { ...l.particles, [key]: v * k }; undo.mark(); Doc.markDirty(); Stage.dirty(); };
    if (!q) {
      body.append(h('p', { class: 'mg-note' }, 'Make this layer fall, float or sparkle on every frame. Tip: use a new empty layer at the top.'),
        h('div', { class: 'mg-grid' }, ...this.PARTICLES.map(([t, name]) => h('button', { class: 'btn', onclick: () => { UI.closeFloat(); set({ type: t, color: t === 'rain' ? '#9ec5ff' : t === 'leaves' ? '#e07a1f' : t === 'sparks' ? '#ffd166' : '#ffffff', amount: t === 'rain' ? 300 : t === 'sparks' ? 80 : 150 }, 'Add particles'); } }, name))));
    } else {
      const inp = h('input', { type: 'color', value: q.color, class: 'mg-color' });
      inp.addEventListener('change', () => set({ color: inp.value }));
      body.append(UI.seg({ options: this.PARTICLES, value: q.type, onChange: (v) => set({ type: v }), cls: 'mg-chips' }),
        h('label', { class: 'mg-crow' }, h('span', null, 'Colour'), inp),
        UI.slider({ label: 'How many', min: 5, max: 1500, step: 5, value: q.amount, onInput: live('amount') }),
        UI.slider({ label: 'Size', min: 20, max: 400, step: 5, value: Math.round(q.size * 100), fmt: (v) => v + '%', onInput: live('size', 0.01) }),
        UI.slider({ label: 'Speed', min: 10, max: 400, step: 5, value: Math.round(q.speed * 100), fmt: (v) => v + '%', onInput: live('speed', 0.01) }),
        UI.slider({ label: 'Wind', min: -30, max: 30, value: q.wind, onInput: live('wind') }),
        h('div', { class: 'mg-row' }, h('button', { class: 'btn small', onclick: () => set({ seed: 1 + Math.floor(Math.random() * 999) }) }, icon('refresh'), 'Mix them up'),
          h('button', { class: 'btn small danger', onclick: () => { UI.closeFloat(); set(null, 'Remove particles'); } }, icon('trash'), 'Remove')));
    }
    UI.popover(anchor, body, '', () => undo.flush('Particle settings'));
  },
};

/* ---------- Trace: shift and trace (move the onion skin to trace it somewhere else) ---------- */
Tools.def({
  id: 'trace', name: 'Trace', icon: 'onion', hidden: true, mega: true, docSpace: true,
  corners() {
    const p = Doc.p, t = MegaFx.trace || { x: 0, y: 0, r: 0, s: 1 }, M = MegaFx.traceMatrix(t);
    return [[0, 0], [p.width, 0], [p.width, p.height], [0, p.height]].map(([x, y]) => { const q = M.transformPoint(new DOMPoint(x, y)); return { x: q.x, y: q.y }; });
  },
  down(p) {
    if (!Doc.p.settings.onion.on) { Doc.p.settings.onion.on = true; Bus.emit('onion'); }
    this.d = { mode: Mega.hitBox(p, this.corners()), p0: p, t0: { ...(MegaFx.trace || { x: 0, y: 0, r: 0, s: 1 }) } };
  },
  move(p) {
    const d = this.d;
    if (!d) return;
    const t = { ...d.t0 }, c = { x: Doc.p.width / 2 + t.x, y: Doc.p.height / 2 + t.y };
    if (d.mode === 'move') { t.x = d.t0.x + p.x - d.p0.x; t.y = d.t0.y + p.y - d.p0.y; }
    else if (d.mode === 'turn') t.r = d.t0.r + (Math.atan2(p.y - c.y, p.x - c.x) - Math.atan2(d.p0.y - c.y, d.p0.x - c.x)) * 180 / Math.PI;
    else t.s = clamp(d.t0.s * Math.hypot(p.x - c.x, p.y - c.y) / Math.max(1, Math.hypot(d.p0.x - c.x, d.p0.y - c.y)), 0.05, 20);
    MegaFx.trace = t;
    Render.onionCache.clear();
    Stage.dirty();
  },
  up() { this.d = null; },
  cancel() { this.d = null; },
  overlay(o) {
    if (!Doc.p) return;
    Mega.drawBox(o, this.corners(), '#f472b6', (o, B) => {
      o.fillStyle = 'rgba(0,0,0,.65)'; o.font = '600 12px system-ui, sans-serif';
      const label = 'Trace: drag the onion skin · corners: size · yellow: turn · tap Trace again to put it back';
      const w = o.measureText(label).width + 14;
      o.fillRect(B.knob.x - w / 2, B.knob.y - 38, w, 20); o.fillStyle = '#fff'; o.textAlign = 'center'; o.fillText(label, B.knob.x, B.knob.y - 24);
    });
  },
});
MegaFx.traceMatrix = (t) => {
  const p = Doc.p;
  return new DOMMatrix().translate(p.width / 2 + t.x, p.height / 2 + t.y).rotate(t.r).scale(t.s).translate(-p.width / 2, -p.height / 2);
};
