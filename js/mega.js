'use strict';
/* Mega Studio (Luke, 2026-12-09: "a third part ... drawing studio and mega studio", with what Toon Boom Harmony has).
   The top bar's workspace button picks Painting / Studio / Mega Studio (Prefs.d.workspace). Mega Studio is Studio plus
   the Mega bar (#megabar, top of the drawing) with the big-studio tools. What they make is part of the animation, so
   it plays and exports in every workspace; only the buttons live in Mega Studio.

   This file: the workspace, the Mega bar, ease curves, pegs (move / turn / size / bend a layer or a closed group over
   time) and the camera (pan / zoom / turn over time, with depth for parallax). Effects, particles, light table and
   shift-and-trace are in megafx.js; linked colours, swaps, lip-sync, Xsheet and controllers in megaplus.js.

   Data (plain JSON, saved with the project):
   - layer.peg = { px, py, keys: { frameId: { x, y, s, r, b, e } } }  pivot px/py in the layer's own pixels; x/y move,
     s size, r turn (degrees), b bend (degrees, along the line from the pivot to the far end), e = ease to the next key.
   - layer.depth = number (0 = normal, bigger = farther away: moves less when the camera moves; -0.5 = nearer).
   - p.settings.mega = { camera: { keys: { frameId: { x, y, z, r, e } } }, palette, controllers }  (camera x/y = centre
     of what it sees, z zoom, r turn).
   Edits always replace these objects (never change them in place): Doc.snap keeps shallow copies for undo. */
const Ease = {
  NAMES: [['even', 'Even'], ['smooth', 'Smooth'], ['in', 'Slow start'], ['out', 'Slow end'], ['over', 'Overshoot'], ['bounce', 'Bounce'], ['hold', 'Hold']],
  CURVES: { even: [0, 0, 1, 1], smooth: [0.42, 0, 0.58, 1], in: [0.55, 0, 1, 1], out: [0, 0, 0.45, 1], over: [0.3, 0, 0.45, 1.45] },
  curve(e) { return Array.isArray(e) ? e : this.CURVES[e] || null; },
  at(e, t) {
    t = clamp(t, 0, 1);
    if (e === 'hold') return t < 1 ? 0 : 1;
    if (e === 'bounce') { // falls in and bounces to a stop
      const n = 7.5625, d = 2.75;
      if (t < 1 / d) return n * t * t;
      if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75;
      if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375;
      return n * (t -= 2.625 / d) * t + 0.984375;
    }
    const [x1, y1, x2, y2] = this.curve(e) || this.CURVES.smooth;
    const bx = (u) => 3 * (1 - u) * (1 - u) * u * x1 + 3 * (1 - u) * u * u * x2 + u * u * u;
    const by = (u) => 3 * (1 - u) * (1 - u) * u * y1 + 3 * (1 - u) * u * u * y2 + u * u * u;
    let lo = 0, hi = 1, u = t;
    for (let k = 0; k < 30; k++) { u = (lo + hi) / 2; if (bx(u) < t) lo = u; else hi = u; }
    return by(u);
  },
  label(e) { return Array.isArray(e) ? 'Own curve' : (this.NAMES.find((n) => n[0] === e) || [0, 'Smooth'])[1]; },
};

const Mega = {
  preview: null, // { owner, v } while a Move / Camera drag is going on

  /* ---------- workspace ---------- */
  ws() { return Prefs.d.workspace || (Prefs.d.painting ? 'painting' : 'studio'); },
  on() { return this.ws() === 'mega'; },
  setWorkspace(ws) {
    Prefs.d.workspace = ws;
    Editor.setPainting(ws === 'painting');
    $('#editor').classList.toggle('mega', ws === 'mega');
    if (ws !== 'mega' && Tools.defs[Tools.id] && Tools.defs[Tools.id].mega) Tools.set('brush');
    this.renderBar();
    Stage.dirty();
  },
  workspaceMenu(anchor) {
    const cur = this.ws();
    UI.menu(anchor, [
      { label: 'Painting', icon: 'brush', checked: cur === 'painting', hint: 'just the drawing', onClick: () => this.setWorkspace('painting') },
      { label: 'Studio', icon: 'frames', checked: cur === 'studio', hint: 'frames and layers', onClick: () => this.setWorkspace('studio') },
      { label: 'Mega Studio', icon: 'sparkles', checked: cur === 'mega', hint: 'camera, moves, effects…', onClick: () => this.setWorkspace('mega') },
    ]);
  },

  /* ---------- the Mega bar ---------- */
  init() {
    this.bar = h('div', { id: 'megabar', class: 'hidden', role: 'toolbar', 'aria-label': 'Mega Studio' });
    $('#stage').append(this.bar);
    UI.dragScroll(this.bar, { y: false });
    for (const ev of ['tool', 'layer', 'structure', 'frame']) Bus.on(ev, () => this.syncBar());
    Bus.on('project', () => this.renderBar());
    this.renderBar();
  },
  BUTTONS: [
    ['peg', 'Move', 'move', 'Move, turn, size or bend this layer over time (a key is made on this frame)'],
    ['camera', 'Camera', 'camera', 'Move, zoom or turn the camera over time'],
    ['curves', 'Curves', 'curve', 'How the move speeds up and slows down from this key to the next'],
    ['depth', 'Depth', 'depth', 'How far away this layer is (far layers move less with the camera)'],
    ['fx', 'Effects', 'sparkles', 'Glow, blur, shadow, light and shade, gradient, mask'],
    ['particles', 'Particles', 'rain', 'Rain, snow, sparks, bubbles, leaves'],
    ['light', 'Light table', 'bulb', 'Fade the other layers while you draw'],
    ['trace', 'Trace', 'onion', 'Shift and trace: drag the onion skin to trace it somewhere else'],
    ['colours', 'Colours', 'palette', 'Linked colours: change a colour everywhere at once'],
    ['swaps', 'Swaps', 'duplicate', 'Drawing swaps: keep drawings (mouths, hands...) and put them on any frame'],
    ['lipsync', 'Lip-sync', 'mouth', 'Pick the mouth for every frame from a sound'],
    ['xsheet', 'Xsheet', 'grid', 'Every drawing on every frame in a table'],
    ['controls', 'Controls', 'dial', 'Master controllers: one slider changes a whole character'],
  ],
  renderBar() {
    if (!this.bar) return;
    const on = this.on() && !!Doc.p;
    this.bar.classList.toggle('hidden', !on);
    if (!on) return;
    this.bar.replaceChildren(...this.BUTTONS.map(([id, label, ic, title]) => {
      const b = h('button', { class: 'mb-btn', dataset: { mega: id }, title, onclick: (e) => this.press(id, e.currentTarget) }, icon(ic), h('span', null, label));
      return b;
    }));
    this.syncBar();
  },
  syncBar() {
    if (!this.bar || this.bar.classList.contains('hidden')) return;
    for (const b of this.bar.children) {
      const id = b.dataset.mega;
      const lit = id === Tools.id || (id === 'light' && Prefs.d.lightTable) || (id === 'trace' && Tools.id === 'trace');
      b.classList.toggle('on', !!lit);
    }
  },
  press(id, anchor) {
    Player.stop();
    if (id === 'trace' && Tools.id === 'trace') { MegaFx.trace = null; Render.onionCache.clear(); Stage.dirty(); }
    if (id === 'peg' || id === 'camera' || id === 'trace') { if (Tools.id === id) Tools.set(Tools.prev && Tools.prev !== id ? Tools.prev : 'brush'); else Tools.set(id); this.syncBar(); return; }
    if (id === 'curves') return this.curvesPopover(anchor);
    if (id === 'depth') return this.depthPopover(anchor);
    if (id === 'light') { Prefs.d.lightTable = !Prefs.d.lightTable; Prefs.save(); this.syncBar(); Stage.dirty(); UI.toast(Prefs.d.lightTable ? 'Light table on: the other layers are faded while you draw' : 'Light table off', 1800); return; }
    const fn = { fx: () => MegaFx.effectsPopover(anchor), particles: () => MegaFx.particlesPopover(anchor), colours: () => MegaPlus.colours(),
      swaps: () => MegaPlus.swapsPopover(anchor), lipsync: () => MegaPlus.lipSync(), xsheet: () => MegaPlus.xsheet(), controls: () => MegaPlus.controllers(anchor) }[id];
    if (fn) fn();
  },

  /* ---------- keys over time ---------- */
  /* frame id → index (rebuilt when the frames change) */
  index(frame) {
    const p = Doc.p;
    if (this._fr !== p.frames || this._frN !== p.frames.length || this._frRev !== Doc.layersRev) {
      this._fr = p.frames; this._frN = p.frames.length; this._frRev = Doc.layersRev;
      this._idx = new Map(p.frames.map((f, i) => [f.id, i]));
    }
    return frame ? this._idx.get(frame.id) ?? -1 : -1;
  },
  idOf(i) { return Doc.p.frames[i] && Doc.p.frames[i].id; },
  /* The keys of a track in frame order: [{ i, k }] */
  keyList(track) {
    if (!track || !track.keys) return [];
    this.index(null);
    const out = [];
    for (const id in track.keys) { const i = this._idx.get(id); if (i !== undefined) out.push({ i, k: track.keys[id] }); }
    return out.sort((a, b) => a.i - b.i);
  },
  /* A track's value at frame index fi (blended between its keys with the first key's ease). */
  valueAt(track, fi, base) {
    const list = this.keyList(track);
    if (!list.length) return { ...base };
    let a = null, b = null;
    for (const q of list) { if (q.i <= fi) a = q; else { b = q; break; } }
    if (!a) return { ...base, ...b.k };
    if (!b) return { ...base, ...a.k };
    const t = Ease.at(a.k.e || 'smooth', (fi - a.i) / (b.i - a.i)), out = { ...base };
    for (const key of Object.keys(base)) {
      const va = a.k[key] ?? base[key], vb = b.k[key] ?? base[key];
      out[key] = typeof va === 'number' ? va + (vb - va) * t : va;
    }
    return out;
  },
  keyAt(track, fi) { const id = this.idOf(fi); return track && track.keys && id ? track.keys[id] || null : null; },

  /* ---------- pegs ---------- */
  PEG0: { x: 0, y: 0, s: 1, r: 0, b: 0 },
  pegAt(l, fi) {
    const pv = this.preview;
    if (pv && pv.owner === l) return pv.v;
    const pm = this.previewMany && this.previewMany.get(l.id); // a master controller being slid
    if (pm) return pm.v;
    return l.peg ? this.valueAt(l.peg, fi, this.PEG0) : null;
  },
  pegMatrix(l, fi) {
    const v = this.pegAt(l, fi);
    if (!v || (!v.x && !v.y && v.s === 1 && !v.r)) return null;
    const pm = this.previewMany && this.previewMany.get(l.id);
    const t = l.peg || (this.preview && this.preview.owner === l && this.preview.track) || (pm && pm.track) || { px: 0, py: 0 };
    return new DOMMatrix().translate(t.px + v.x, t.py + v.y).rotate(v.r).scale(v.s).translate(-t.px, -t.py);
  },
  depthOf(l) {
    if (l.depth) return l.depth;
    for (const g of Doc.ancestors(l)) if (g.depth) return g.depth;
    return 0;
  },
  /* Everything that moves a layer on frame fi: the camera (for its depth), its groups' pegs (outer first), its own. */
  matrix(l, fi, cam) {
    let M = cam ? this.camMatrix(cam, this.depthOf(l)) : null;
    const chain = [...Doc.ancestors(l)].reverse();
    chain.push(l);
    for (const g of chain) {
      if (!g.peg && !(this.preview && this.preview.owner === g) && !(this.previewMany && this.previewMany.has(g.id))) continue;
      const P = this.pegMatrix(g, fi);
      if (P) M = M ? M.multiply(P) : P;
    }
    return M;
  },
  /* the camera the stage shows now (null = the whole drawing) */
  stageCam() { return Player.playing || (this.on() && Prefs.d.camView) ? this.camAt(Doc.fi) : null; },
  /* Stage pointer → the current layer's own pixels (drawing tools on a moved layer draw where you see it). */
  toLayer(x, y) {
    const l = Doc.layer;
    if (!l) return { x, y };
    const M = this.matrix(l, Doc.fi, this.stageCam());
    if (!M) return { x, y };
    const q = M.inverse().transformPoint(new DOMPoint(x, y));
    return { x: q.x, y: q.y };
  },
  fromLayer(x, y) {
    const l = Doc.layer, M = l && this.matrix(l, Doc.fi, this.stageCam());
    if (!M) return { x, y };
    const q = M.transformPoint(new DOMPoint(x, y));
    return { x: q.x, y: q.y };
  },
  /* the row a Move works on: a closed group, else the layer */
  target() { const l = Doc.layer; return l ? Doc.closedRowOf(l) || l : null; },
  /* Where its drawing is on frame fi, in its own pixels (null if nothing). */
  bounds(t, fi) {
    const f = Doc.p.frames[fi];
    let b = null;
    for (const l of Doc.layersOf(t)) {
      const c = l.rig ? null : Doc.shownCell(f, l);
      if (!c || !c.canvas) continue;
      const r = trimBounds(c.canvas);
      if (r) b = rectUnion(b, { x: c.x + r.x, y: c.y + r.y, w: r.w, h: r.h });
    }
    return b;
  },
  /* Set (or replace) a key on frame fi. One undo step. */
  setPegKey(t, fi, v, label = 'Move layer') {
    const id = this.idOf(fi);
    Doc.change(label, () => {
      const peg = t.peg ? { ...t.peg, keys: { ...t.peg.keys } } : this.newPeg(t, fi);
      const old = peg.keys[id];
      peg.keys[id] = { x: v.x, y: v.y, s: v.s, r: v.r, b: v.b, e: old ? old.e : 'smooth' };
      t.peg = peg;
    });
  },
  newPeg(t, fi) {
    const b = this.bounds(t, fi) || { x: 0, y: 0, w: Doc.p.width, h: Doc.p.height };
    return { px: b.x + b.w / 2, py: b.y + b.h / 2, keys: {} };
  },

  /* ---------- camera ---------- */
  camData() { const s = Doc.p.settings; return (s.mega && s.mega.camera) || null; },
  CAM0() { const p = Doc.p; return { x: p.width / 2, y: p.height / 2, z: 1, r: 0 }; },
  camAt(fi) {
    const pv = this.preview;
    if (pv && pv.owner === 'camera') return pv.v;
    const c = this.camData();
    if (!c || !Object.keys(c.keys).length) return null;
    return this.valueAt(c, fi, this.CAM0());
  },
  camMatrix(v, depth = 0) {
    const p = Doc.p, W = p.width, H = p.height, f = 1 / (1 + Math.max(-0.9, depth));
    const cx = W / 2 + (v.x - W / 2) * f, cy = H / 2 + (v.y - H / 2) * f, z = Math.max(0.02, 1 + (v.z - 1) * f);
    return new DOMMatrix().translate(W / 2, H / 2).scale(z).rotate(-v.r * f).translate(-cx, -cy);
  },
  setCamKey(fi, v) {
    const id = this.idOf(fi), s = Doc.p.settings;
    Doc.change('Move camera', () => {
      const mega = { ...(s.mega || {}) }, cam = mega.camera ? { ...mega.camera, keys: { ...mega.camera.keys } } : { keys: {} };
      const old = cam.keys[id];
      cam.keys[id] = { x: v.x, y: v.y, z: v.z, r: v.r, e: old ? old.e : 'smooth' };
      mega.camera = cam; s.mega = mega;
    });
  },
  /* the 4 corners of what the camera sees, in drawing pixels */
  camCorners(v) {
    const p = Doc.p, M = this.camMatrix(v).inverse();
    return [[0, 0], [p.width, 0], [p.width, p.height], [0, p.height]].map(([x, y]) => { const q = M.transformPoint(new DOMPoint(x, y)); return { x: q.x, y: q.y }; });
  },

  /* ---------- edits that replace a key's ease, or remove keys ---------- */
  /* The track the Curves button works on and the key it changes: the key on this frame, or the one before it. */
  curTrack() {
    if (Tools.id === 'camera') return { kind: 'camera', track: this.camData(), name: 'Camera' };
    const t = this.target();
    return t ? { kind: 'peg', owner: t, track: t.peg || null, name: t.name } : null;
  },
  editTrack(ct, label, fn) {
    Doc.change(label, () => {
      if (ct.kind === 'camera') {
        const s = Doc.p.settings, mega = { ...(s.mega || {}) }, cam = { ...(mega.camera || { keys: {} }) };
        cam.keys = { ...cam.keys }; fn(cam); mega.camera = cam; s.mega = mega;
      } else {
        const peg = { ...(ct.owner.peg || { keys: {} }) };
        peg.keys = { ...peg.keys }; fn(peg);
        ct.owner.peg = Object.keys(peg.keys).length ? peg : undefined;
        if (!ct.owner.peg) delete ct.owner.peg;
      }
    });
  },
  curvesPopover(anchor) {
    const ct = this.curTrack();
    if (!ct) return;
    const list = this.keyList(ct.track);
    let at = null;
    for (const q of list) if (q.i <= Doc.fi) at = q;
    const body = h('div', { class: 'mg-pop' }, h('div', { class: 'section-t' }, ct.name + (Tools.id === 'camera' ? '' : ': moves')));
    if (!list.length) {
      body.append(h('p', { class: 'mg-note' }, Tools.id === 'camera' ? 'The camera has no keys yet. Pick Camera and drag the camera box on a frame.' : 'No moves yet. Pick Move and drag the layer on a frame: that makes a key. Make another key on a later frame, and the frames between are filled in.'));
      UI.popover(anchor, body); return;
    }
    if (!at) at = list[0];
    const next = list.find((q) => q.i > at.i);
    body.append(h('p', { class: 'mg-note' }, next ? `From the key on frame ${at.i + 1} to frame ${next.i + 1}:` : `Key on frame ${at.i + 1} (the last one: make a later key to see a curve).`));
    let ease = at.k.e || 'smooth';
    const id = this.idOf(at.i);
    const save = (e) => { ease = e; this.editTrack(ct, 'Change curve', (tr) => { tr.keys[id] = { ...tr.keys[id], e }; }); draw(); };
    const cv = h('canvas', { class: 'mg-curve', width: 440, height: 440, style: { width: '220px', height: '220px' } });
    const draw = () => {
      const x = cv.getContext('2d'), S = 440, P = 60, I = S - 2 * P;
      x.clearRect(0, 0, S, S);
      x.fillStyle = 'rgba(127,127,127,.12)'; x.fillRect(P, P, I, I);
      x.strokeStyle = 'rgba(127,127,127,.5)'; x.lineWidth = 2; x.strokeRect(P, P, I, I);
      x.strokeStyle = '#a78bfa'; x.lineWidth = 6; x.beginPath();
      for (let k = 0; k <= 100; k++) { const t = k / 100, y = Ease.at(ease, t); x[k ? 'lineTo' : 'moveTo'](P + t * I, P + (1 - y) * I); }
      x.stroke();
      const c = Ease.curve(ease);
      if (c) {
        x.fillStyle = '#fbbf24'; x.strokeStyle = '#fbbf24'; x.lineWidth = 3;
        for (const [hx, hy, ox, oy] of [[c[0], c[1], 0, 0], [c[2], c[3], 1, 1]]) {
          x.beginPath(); x.moveTo(P + ox * I, P + (1 - oy) * I); x.lineTo(P + hx * I, P + (1 - hy) * I); x.stroke();
          x.beginPath(); x.arc(P + hx * I, P + (1 - hy) * I, 14, 0, TAU); x.fill();
        }
      }
    };
    // drag the yellow handles to make your own curve
    cv.addEventListener('pointerdown', (e) => {
      const c = Ease.curve(ease);
      if (!c) return;
      const r = cv.getBoundingClientRect(), pos = (ev) => ({ t: ((ev.clientX - r.left) / r.width * 440 - 60) / 320, y: 1 - ((ev.clientY - r.top) / r.height * 440 - 60) / 320 });
      const q = pos(e), d0 = Math.hypot(q.t - c[0], q.y - c[1]), d1 = Math.hypot(q.t - c[2], q.y - c[3]);
      const which = d0 < d1 ? 0 : 2, cur = c.slice();
      cv.setPointerCapture(e.pointerId);
      const mv = (ev) => { const p = pos(ev); cur[which] = clamp(p.t, 0, 1); cur[which + 1] = clamp(p.y, -0.6, 1.6); ease = cur.slice(); draw(); };
      const up = () => { cv.removeEventListener('pointermove', mv); cv.removeEventListener('pointerup', up); save(cur.map((n) => Math.round(n * 100) / 100)); };
      cv.addEventListener('pointermove', mv); cv.addEventListener('pointerup', up);
    });
    const chips = UI.seg({ options: Ease.NAMES.map(([v, l]) => [v, l]), value: Array.isArray(ease) ? null : ease, onChange: (v) => save(v), cls: 'mg-chips' });
    body.append(cv, chips, h('div', { class: 'mg-row' },
      h('button', { class: 'btn small', onclick: () => { UI.closeFloat(); this.editTrack(ct, 'Remove key', (tr) => { delete tr.keys[id]; }); } }, icon('trash'), 'Remove this key'),
      h('button', { class: 'btn small', onclick: () => { UI.closeFloat(); this.editTrack(ct, ct.kind === 'camera' ? 'Reset camera' : 'Remove moves', (tr) => { tr.keys = {}; }); } }, icon('refresh'), ct.kind === 'camera' ? 'Reset the camera' : 'Remove all moves')));
    draw();
    UI.popover(anchor, body);
  },
  /* Sliders that change things live: one undo step for all of it (flush when done, or before another change). */
  liveUndo() {
    let before = Doc.snap(), dirty = false;
    return {
      mark() { dirty = true; },
      reset() { before = Doc.snap(); dirty = false; },
      flush(label = 'Change') { if (dirty && Doc.p) { Doc.pushChange(label, before); } before = Doc.p ? Doc.snap() : null; dirty = false; },
    };
  },
  depthPopover(anchor) {
    const t = this.target();
    if (!t) return;
    const undo = this.liveUndo();
    const body = h('div', { class: 'mg-pop' }, h('div', { class: 'section-t' }, 'Depth: ' + t.name),
      h('p', { class: 'mg-note' }, 'Far away layers (a sky, mountains) move less when the camera moves; near ones move more. You see it when the camera moves.'),
      UI.slider({ label: 'Distance', min: -50, max: 900, step: 10, value: Math.round((t.depth || 0) * 100), fmt: (v) => v === 0 ? 'normal' : v < 0 ? 'near' : (v / 100 + 1).toFixed(1) + '× far',
        onInput: (v) => { t.depth = v / 100 || undefined; if (!t.depth) delete t.depth; undo.mark(); Doc.markDirty(); Stage.dirty(); } }),
      UI.toggle({ label: 'Look through the camera', value: !!Prefs.d.camView, onChange: (v) => { Prefs.d.camView = v; Prefs.save(); Stage.dirty(); } }));
    UI.popover(anchor, body, '', () => undo.flush('Depth'));
  },

  /* ---------- the Move and Camera boxes ---------- */
  /* corners (drawing pixels) of the box around a target, as it shows now */
  pegBox(t) {
    const b = this.bounds(t, Doc.fi) || { x: 0, y: 0, w: Doc.p.width, h: Doc.p.height };
    const M = this.matrix(t, Doc.fi, this.stageCam()) || new DOMMatrix();
    const pts = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map(([x, y]) => { const q = M.transformPoint(new DOMPoint(x, y)); return { x: q.x, y: q.y }; });
    const peg = t.peg || this.newPeg(t, Doc.fi), pv = M.transformPoint(new DOMPoint(peg.px, peg.py));
    return { pts, pivot: { x: pv.x, y: pv.y }, b, peg };
  },
  /* screen points of a box: 4 corners, a turn knob above the top edge */
  screenBox(pts) {
    const s = pts.map((q) => Stage.toScreen(q.x, q.y));
    const top = { x: (s[0].x + s[1].x) / 2, y: (s[0].y + s[1].y) / 2 }, cen = { x: (s[0].x + s[2].x) / 2, y: (s[0].y + s[2].y) / 2 };
    let dx = top.x - cen.x, dy = top.y - cen.y; const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
    return { s, top, knob: { x: top.x + dx * 34, y: top.y + dy * 34 }, cen };
  },
  drawBox(o, pts, color, extra) {
    const B = this.screenBox(pts);
    o.save();
    o.lineWidth = 2; o.strokeStyle = 'rgba(0,0,0,.6)'; o.setLineDash([]);
    const outline = () => { o.beginPath(); B.s.forEach((q, i) => (i ? o.lineTo(q.x, q.y) : o.moveTo(q.x, q.y))); o.closePath(); o.stroke(); };
    outline(); o.strokeStyle = color; o.setLineDash([7, 5]); outline(); o.setLineDash([]);
    o.beginPath(); o.moveTo(B.top.x, B.top.y); o.lineTo(B.knob.x, B.knob.y); o.strokeStyle = color; o.stroke();
    o.fillStyle = '#ffc933'; o.strokeStyle = '#1a2030'; o.lineWidth = 1.5;
    o.beginPath(); o.arc(B.knob.x, B.knob.y, 9, 0, TAU); o.fill(); o.stroke();
    o.fillStyle = '#fff';
    for (const q of B.s) { o.beginPath(); o.rect(q.x - 7, q.y - 7, 14, 14); o.fill(); o.stroke(); }
    if (extra) extra(o, B);
    o.restore();
  },
  hitBox(p, pts) {
    const B = this.screenBox(pts), R = p.type === 'mouse' ? 12 : 24;
    if (Math.hypot(B.knob.x - p.sx, B.knob.y - p.sy) <= R) return 'turn';
    for (const q of B.s) if (Math.hypot(q.x - p.sx, q.y - p.sy) <= R) return 'size';
    return 'move';
  },
};

/* ---------- the Move tool (pegs) ---------- */
Tools.def({
  id: 'peg', name: 'Move', icon: 'move', hidden: true, mega: true, docSpace: true,
  down(p) {
    const t = Mega.target();
    if (!t) return;
    if (t.locked) { UI.toast(`"${t.name}" is locked. Unlock it to move it.`); return; }
    if (t.rig) { UI.toast(`"${t.name}" is a rigged character: pose it with the Rig tool, or move the group it is in.`); return; }
    const box = Mega.pegBox(t), B = Mega.screenBox(box.pts), R = p.type === 'mouse' ? 12 : 24;
    const piv = Stage.toScreen(box.pivot.x, box.pivot.y), far = t.kind === 'group' ? null : this.bendDot(box); // bending is for one drawing layer
    let mode = Mega.hitBox(p, box.pts);
    if (Math.hypot(piv.x - p.sx, piv.y - p.sy) <= R) mode = 'pivot';
    else if (far && Math.hypot(far.x - p.sx, far.y - p.sy) <= R) mode = 'bend';
    const v0 = Mega.pegAt(t, Doc.fi) || { ...Mega.PEG0 };
    this.d = { t, mode, p0: p, v0: { ...v0 }, peg: box.peg, pivot: box.pivot, B, moved: false };
  },
  /* the dot for bending: at the far end of the drawing from the pivot */
  bendDot(box) {
    const mids = [0, 1, 2, 3].map((k) => ({ x: (box.pts[k].x + box.pts[(k + 1) % 4].x) / 2, y: (box.pts[k].y + box.pts[(k + 1) % 4].y) / 2 }));
    mids.sort((a, b) => Math.hypot(b.x - box.pivot.x, b.y - box.pivot.y) - Math.hypot(a.x - box.pivot.x, a.y - box.pivot.y));
    if (Math.hypot(mids[0].x - box.pivot.x, mids[0].y - box.pivot.y) < 20) return null;
    return Stage.toScreen(mids[0].x, mids[0].y);
  },
  move(p) {
    const d = this.d;
    if (!d) return;
    if (!d.moved && Math.hypot(p.sx - d.p0.sx, p.sy - d.p0.sy) < 3) return;
    d.moved = true;
    const v = { ...d.v0 }, pv = d.pivot;
    if (d.mode === 'move') { v.x = d.v0.x + (p.x - d.p0.x); v.y = d.v0.y + (p.y - d.p0.y); }
    else if (d.mode === 'turn') {
      let a = d.v0.r + (Math.atan2(p.y - pv.y, p.x - pv.x) - Math.atan2(d.p0.y - pv.y, d.p0.x - pv.x)) * 180 / Math.PI;
      if (p.shift) a = Math.round(a / 15) * 15;
      v.r = a;
    } else if (d.mode === 'size') {
      const k = Math.hypot(p.x - pv.x, p.y - pv.y) / Math.max(1, Math.hypot(d.p0.x - pv.x, d.p0.y - pv.y));
      v.s = clamp(d.v0.s * k, 0.02, 50);
    } else if (d.mode === 'bend') {
      const a0 = Math.atan2(d.p0.y - pv.y, d.p0.x - pv.x), a1 = Math.atan2(p.y - pv.y, p.x - pv.x);
      let da = (a1 - a0) * 180 / Math.PI; while (da > 180) da -= 360; while (da < -180) da += 360;
      v.b = clamp(d.v0.b + da * 2, -360, 360);
    } else if (d.mode === 'pivot') {
      d.pivotTo = { x: p.x, y: p.y };
      Stage.dirtyOverlay();
      return;
    }
    Mega.preview = { owner: d.t, v, track: d.peg };
    Stage.dirty();
  },
  up() {
    const d = this.d;
    this.d = null;
    if (!d) return;
    const pv = Mega.preview;
    Mega.preview = null;
    if (d.mode === 'pivot' && d.pivotTo) {
      // the pivot is where turning, sizing and bending happen around; it is in the layer's own pixels
      const M = Mega.matrix(d.t, Doc.fi, Mega.stageCam()) || new DOMMatrix(), q = M.inverse().transformPoint(new DOMPoint(d.pivotTo.x, d.pivotTo.y));
      Doc.change('Move pivot', () => { d.t.peg = { ...(d.t.peg || Mega.newPeg(d.t, Doc.fi)), px: q.x, py: q.y }; if (!d.t.peg.keys) d.t.peg.keys = {}; });
      return;
    }
    if (!d.moved || !pv) { Stage.dirty(); return; }
    if (!d.t.peg) Doc.change('Move layer', () => { d.t.peg = { ...d.peg, keys: {} }; });
    Mega.setPegKey(d.t, Doc.fi, pv.v);
  },
  cancel() { this.d = null; Mega.preview = null; Stage.dirty(); },
  overlay(o) {
    const t = Mega.target();
    if (!t || !Doc.p) return;
    const box = Mega.pegBox(t), key = Mega.keyAt(t.peg, Doc.fi);
    Mega.drawBox(o, box.pts, key ? '#ff9f1c' : '#fff', (o, B) => {
      const pv = this.d && this.d.pivotTo ? this.d.pivotTo : box.pivot, s = Stage.toScreen(pv.x, pv.y);
      o.strokeStyle = '#1a2030'; o.fillStyle = '#4ade80'; o.lineWidth = 2;
      o.beginPath(); o.arc(s.x, s.y, 8, 0, TAU); o.fill(); o.stroke();
      o.beginPath(); o.moveTo(s.x - 12, s.y); o.lineTo(s.x + 12, s.y); o.moveTo(s.x, s.y - 12); o.lineTo(s.x, s.y + 12); o.stroke();
      const f = t.kind === 'group' ? null : this.bendDot(box);
      if (f) { o.fillStyle = '#38bdf8'; o.beginPath(); o.arc(f.x, f.y, 9, 0, TAU); o.fill(); o.stroke(); }
      o.fillStyle = 'rgba(0,0,0,.65)'; o.font = '600 12px system-ui, sans-serif';
      const label = key ? 'Key on this frame' : (t.peg ? 'Drag: makes a key here' : 'Drag to move · corners: size · yellow: turn · blue: bend · green: pivot');
      const w = o.measureText(label).width + 14;
      o.fillRect(B.knob.x - w / 2, B.knob.y - 38, w, 20); o.fillStyle = '#fff'; o.textAlign = 'center'; o.fillText(label, B.knob.x, B.knob.y - 24);
    });
  },
});

/* ---------- the Camera tool ---------- */
Tools.def({
  id: 'camera', name: 'Camera', icon: 'camera', hidden: true, mega: true, docSpace: true,
  down(p) {
    const v0 = Mega.camAt(Doc.fi) || Mega.CAM0(), pts = Mega.camCorners(v0);
    this.d = { mode: Mega.hitBox(p, pts), p0: p, v0: { ...v0 }, moved: false };
  },
  move(p) {
    const d = this.d;
    if (!d) return;
    if (!d.moved && Math.hypot(p.sx - d.p0.sx, p.sy - d.p0.sy) < 3) return;
    d.moved = true;
    const v = { ...d.v0 };
    if (d.mode === 'move') { v.x = d.v0.x + (p.x - d.p0.x); v.y = d.v0.y + (p.y - d.p0.y); }
    else if (d.mode === 'turn') v.r = d.v0.r + (Math.atan2(p.y - d.v0.y, p.x - d.v0.x) - Math.atan2(d.p0.y - d.v0.y, d.p0.x - d.v0.x)) * 180 / Math.PI;
    else v.z = clamp(d.v0.z * Math.hypot(d.p0.x - d.v0.x, d.p0.y - d.v0.y) / Math.max(1, Math.hypot(p.x - d.v0.x, p.y - d.v0.y)), 0.05, 40);
    Mega.preview = { owner: 'camera', v };
    Stage.dirty();
  },
  up() {
    const d = this.d, pv = Mega.preview;
    this.d = null; Mega.preview = null;
    if (!d || !d.moved || !pv) { Stage.dirty(); return; }
    Mega.setCamKey(Doc.fi, pv.v);
  },
  cancel() { this.d = null; Mega.preview = null; Stage.dirty(); },
  overlay(o) {
    if (!Doc.p) return;
    const v = Mega.camAt(Doc.fi) || Mega.CAM0(), key = Mega.keyAt(Mega.camData(), Doc.fi);
    Mega.drawBox(o, Mega.camCorners(v), key ? '#ff9f1c' : '#7dd3fc', (o, B) => {
      o.fillStyle = 'rgba(0,0,0,.65)'; o.font = '600 12px system-ui, sans-serif';
      const label = key ? 'Camera key on this frame' : 'Camera: drag to move · corners: zoom · yellow: turn';
      const w = o.measureText(label).width + 14;
      o.fillRect(B.knob.x - w / 2, B.knob.y - 38, w, 20); o.fillStyle = '#fff'; o.textAlign = 'center'; o.fillText(label, B.knob.x, B.knob.y - 24);
    });
  },
});
