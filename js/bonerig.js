'use strict';
/* Bendy characters, made in the Character Rigger (rigger.js): drawing them in the animation, posing them with the
   Rig tool, and saving them. A character is a layer GROUP with a rig: the layers inside the group are its parts,
   drawn and changed like any layer. A part keeps its drawing on later frames until a new version is drawn on some
   frame (Doc.shownCell / heldCell), so fixing a part fixes it from there on, and drawing a different hand or mouth
   on one frame swaps it from that frame. rig.js hands everything over to BoneRig when rig.kind is 'bones'.
   group.rig = { kind: 'bones', id, name, place: { x, y, s }, soft,
     skel,                                    // skeleton (bones.js), in drawing pixels before place
     keys: { [frameId]: { ease, pose: { rot: { [boneId]: radians }, tx, ty } } },
     parts: [] }                              // unused (older code checks parts.length on cut-out characters)
   part layer.bindTo: '' bends with its bones, or a bone id it is stuck to. */
const BoneRig = {
  meshes: new WeakMap(), // drawing canvas -> its mesh (shared by copies and undo snapshots; rebuilt when it changes)
  pins: new Map(),       // group id -> { chain: { x, y, th } }: hands and feet pinned while posing
  clip: null,
  drag: null,
  told: new Set(),

  is: (rig) => !!rig && rig.kind === 'bones',

  /* ---------- data ---------- */
  make({ name, skel, soft }) {
    return { kind: 'bones', id: uid(), name, place: { x: 0, y: 0, s: 1 }, soft, skel: Skel.clone(skel), keys: {}, parts: [] };
  },
  clone(rig) {
    const c = { kind: 'bones', id: rig.id, name: rig.name, place: { ...rig.place }, soft: rig.soft, skel: Skel.clone(rig.skel), keys: JSON.parse(JSON.stringify(rig.keys)), parts: [] };
    if (rig.legacy) Object.defineProperty(c, 'legacy', { value: rig.legacy, writable: true, configurable: true });
    return c;
  },
  toData(rig, keepKeys = true) {
    const live = Doc.p ? new Set(Doc.p.frames.map((f) => f.id)) : null, keys = {};
    if (keepKeys) for (const id in rig.keys) if (!live || live.has(id)) keys[id] = rig.keys[id];
    return { kind: 'bones', id: rig.id, name: rig.name, place: { ...rig.place }, soft: rig.soft, skel: Skel.clone(rig.skel), keys: JSON.parse(JSON.stringify(keys)) };
  },
  async fromData(d) {
    const skel = d.skel && d.skel.bones && d.skel.bones.length ? { derived: {}, chains: {}, names: {}, next: 1, ...d.skel, ver: (d.skel.ver || 1) + 1 } : Skel.create('free', { x0: 0, y0: 0, x1: 100, y1: 100 });
    const rig = { kind: 'bones', id: d.id || uid(), name: d.name || 'Character', place: { x: 0, y: 0, s: 1, ...(d.place || {}) }, soft: d.soft ?? 0.5, skel, keys: d.keys || {}, parts: [] };
    // characters saved before groups (and saved characters) carry their part pictures: they become layers (upgrade)
    if (d.parts && d.parts.length) {
      const legacy = [];
      for (const p of d.parts) {
        try { legacy.push({ name: p.name || 'Part', c: await Rig.loadImg(p.url), x: +p.x || 0, y: +p.y || 0, visible: p.visible !== false, bindTo: p.bindTo || '' }); }
        catch (e) { console.warn('A character part could not be read', e); }
      }
      Object.defineProperty(rig, 'legacy', { value: legacy, writable: true, configurable: true });
    }
    return rig;
  },
  /* After a project loads: a character still on a single layer (saved before groups) becomes a group of layers. */
  upgrade(p) {
    let n = 0;
    for (const g of p.layers.slice()) {
      if (!this.is(g.rig) || g.kind === 'group') continue;
      const kids = (g.rig.legacy || []).map((pt) => {
        const l = { ...Doc.newLayer(pt.name), parent: g.id, visible: pt.visible, bindTo: pt.bindTo, role: pt.role || '' };
        p.frames[0].cells[l.id] = new Cell(pt.c, pt.x, pt.y);
        return l;
      });
      g.kind = 'group'; g.open = false;
      p.layers.splice(p.layers.indexOf(g), 0, ...kids);
      g.rig.legacy = null;
      n++;
    }
    return n;
  },

  /* ---------- poses and in-betweens ---------- */
  poseAt(rig, fi) {
    const list = Rig.sorted(rig);
    if (!list.length) return Skel.pose();
    if (fi <= list[0].i) return list[0].k.pose;
    const last = list[list.length - 1];
    if (fi >= last.i) return last.k.pose;
    let a = 0;
    while (list[a + 1].i <= fi) a++;
    const A = list[a], B = list[a + 1];
    if (A.i === fi || A.k.ease === 'step') return A.k.pose;
    const st = Rig.timing().starts;
    return this.mix(A.k.pose, B.k.pose, Rig.ease((st[fi] - st[A.i]) / ((st[B.i] - st[A.i]) || 1), A.k.ease));
  },
  /* In-between: every bone turns the short way round from one key pose to the next; stretches blend evenly
     (by ratio, so going from 1/2 to 2 passes through 1). */
  mix(p, q, t) {
    const rot = {}, pr = p.rot || {}, qr = q.rot || {}, scl = {}, ps = p.scl || {}, qs = q.scl || {};
    for (const id of new Set([...Object.keys(pr), ...Object.keys(qr)])) { const a = pr[id] || 0; rot[id] = a + Bones.wrapAngle((qr[id] || 0) - a) * t; }
    for (const id of new Set([...Object.keys(ps), ...Object.keys(qs)])) scl[id] = Math.exp(lerp(Math.log(ps[id] || 1), Math.log(qs[id] || 1), t));
    return { rot, scl, tx: lerp(p.tx || 0, q.tx || 0, t), ty: lerp(p.ty || 0, q.ty || 0, t) };
  },
  shown(rig) { return this.poseAt(rig, Doc.fi); },
  /* The key pose on this frame, made from what is shown there if it isn't a key yet. */
  editKey(rig) {
    const fid = Doc.frame.id;
    if (!rig.keys[fid]) {
      const prev = Rig.sorted(rig).filter((k) => k.i < Doc.fi).pop();
      rig.keys[fid] = { ease: prev ? prev.k.ease : 'smooth', pose: Skel.copyPose(this.shown(rig)) };
      rig._sortedT = null;
    }
    const k = rig.keys[fid];
    k.pose = { rot: {}, scl: {}, tx: 0, ty: 0, ...k.pose };
    if (!k.pose.scl) k.pose.scl = {};
    return k;
  },
  /* Canvas resized: the skeleton and moves scale with the drawings (the parts are ordinary layers, resized too). */
  resize(rig, s, dx, dy) {
    const sk = rig.skel;
    for (const k in sk.joints) sk.joints[k] = { x: dx + sk.joints[k].x * s, y: dy + sk.joints[k].y * s };
    sk.ver++;
    for (const id in rig.keys) { const q = rig.keys[id].pose; q.tx = (q.tx || 0) * s; q.ty = (q.ty || 0) * s; }
    this.pins.clear();
  },

  /* ---------- drawing ---------- */
  /* The drawing a part shows on a frame: its own, or the last one drawn before it (or the first one after). */
  heldCell(l, frame) {
    const fs = Doc.p.frames, i = Math.max(0, fs.indexOf(frame)), once = (k) => k !== i && Doc.isOnce(fs[k], l);
    for (let k = i; k >= 0; k--) { const c = fs[k].cells[l.id]; if (c && c.canvas && !once(k)) return c; }
    for (let k = i + 1; k < fs.length; k++) { const c = fs[k].cells[l.id]; if (c && c.canvas && !once(k)) return c; }
    return null;
  },
  /* A part's mesh and weights for a drawing at (x, y); made again when the drawing or the skeleton changes. */
  meshFor(src, skel, soft, bindTo) {
    let m = this.meshes.get(src.canvas);
    const ver = src.version || 0;
    if (!m || m.x !== src.x || m.y !== src.y || m.version !== ver) {
      if (m) m.mesh.pieces.forEach((pc) => MeshDraw.free(pc));
      m = { x: src.x, y: src.y, version: ver, mesh: Bind.mesh(src.canvas, src.x, src.y), wkey: '' };
      this.meshes.set(src.canvas, m);
    }
    const key = Skel.sig(skel) + '|' + soft + '|' + (bindTo || '');
    if (m.wkey !== key) { Bind.weigh(m.mesh, skel, soft, bindTo || ''); m.wkey = key; }
    return m.mesh;
  },
  /* Every shown part bent into a pose, positions in drawing pixels (the character's place applied). */
  bent(group, pose, frame) {
    const rig = group.rig, Wd = Skel.world(rig.skel, pose), pl = rig.place || { x: 0, y: 0, s: 1 }, moved = pl.s !== 1 || pl.x || pl.y, list = [];
    for (const l of Doc.partsOf(group)) {
      if (!this.partShown(l, group)) continue;
      const cell = Doc.shownCell(frame, l);
      if (!cell || !cell.canvas) continue;
      for (const pc of this.meshFor(cell, rig.skel, rig.soft, l.bindTo).pieces) {
        Bind.skin(pc, Wd);
        if (moved) for (let v = 0; v < pc.nv * 2; v += 2) { pc.pos[v] = pc.pos[v] * pl.s + pl.x; pc.pos[v + 1] = pc.pos[v + 1] * pl.s + pl.y; }
        list.push(pc);
      }
    }
    return list;
  },
  draw(ctx, group, frame) {
    if (!Doc.p || group.kind !== 'group') return;
    const fi = Rig.timing().index.get(frame.id) ?? 0, list = this.bent(group, this.poseAt(group.rig, fi), frame);
    if (list.length) MeshDraw.render(ctx, list, Doc.p.width, Doc.p.height);
  },
  restBox(rig, group) {
    const cells = group ? Doc.partsOf(group).filter((l) => this.partShown(l, group)).map((l) => Doc.shownCell(Doc.frame, l)).filter((c) => c && c.canvas)
      : (rig.legacy || []).map((p) => ({ canvas: p.c, x: p.x, y: p.y }));
    if (!cells.length) return { x: 0, y: 0, w: 1, h: 1 };
    const x0 = Math.min(...cells.map((c) => c.x)), y0 = Math.min(...cells.map((c) => c.y));
    const x1 = Math.max(...cells.map((c) => c.x + c.canvas.width)), y1 = Math.max(...cells.map((c) => c.y + c.canvas.height));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  },
  drawRest(ctx, rig, group) {
    if (group) for (const l of Doc.partsOf(group)) { if (this.partShown(l, group)) Render.drawCell(ctx, Doc.shownCell(Doc.frame, l)); }
    else for (const p of rig.legacy || []) if (p.visible !== false) ctx.drawImage(p.c, p.x, p.y);
  },
  /* While you draw on one of a character's layers, the stage shows the character unposed (as drawn). */
  flat(group) { return Rig.onStage && Doc.p && Doc.layer && Doc.isUnder(Doc.layer, group) && Tools.id !== 'rig'; },
  /* A part shows when it and the groups between it and the character are visible. */
  partShown(l, group) {
    if (!l.visible) return false;
    for (const g of Doc.ancestors(l)) { if (g === group) return true; if (!g.visible) return false; }
    return true;
  },
  noteDrawing(l) {
    const g = Doc.riggedGroupOf(l);
    if (!g || this.told.has(l.id)) return;
    this.told.add(l.id);
    UI.toast(`Drawing on "${l.name}" of ${g.name}: shown unposed while you draw. It keeps this drawing on later frames until you draw a new version.`, 5200);
  },

  /* ---------- posing on the stage (Rig tool) ---------- */
  toRest(rig, p) { const pl = rig.place; return { x: (p.x - pl.x) / pl.s, y: (p.y - pl.y) / pl.s }; },
  toCanvas(rig, q) { const pl = rig.place; return { x: q.x * pl.s + pl.x, y: q.y * pl.s + pl.y }; },
  pinsOf(layer) { let p = this.pins.get(layer.id); if (!p) this.pins.set(layer.id, (p = {})); return p; },
  footChains(rig) { const T = Skel.T(rig.skel); return Object.keys(T.chains).filter((c) => T.chains[c].foot); },

  down(p, layer) {
    const rig = layer.rig, s = Rig.s(), sk = rig.skel, T = Skel.T(sk), pose = this.shown(rig), Wd = Skel.world(sk, pose), P = this.toRest(rig, p);
    const r = (p.type === 'touch' ? 24 : p.type === 'pen' ? 16 : 12) / Stage.zoom / rig.place.s, pins = this.pinsOf(layer);
    const d = { layer, start: p, moved: false, before: Doc.snap(), P0: P };
    if (Math.hypot(P.x - Wd[0].Hx, P.y - Wd[0].Hy) < r) d.kind = 'move';
    else for (const c of Object.keys(T.chains)) {
      const e = Skel.endOf(sk, Wd, c);
      if ((s.showBones !== false || pins[c]) && Math.hypot(P.x - e.x, P.y - e.y) < r * 0.9) { d.kind = 'reach'; d.chain = c; d.e0 = e; d.tap = true; break; }
    }
    if (!d.kind) {
      let bi = -1;
      const pieces = this.bent(layer, pose, Doc.frame);
      for (let i = pieces.length - 1; i >= 0 && bi < 0; i--) bi = Bind.boneAt(pieces[i], p.x, p.y);
      if (bi < 0 && s.showBones !== false) {
        let bd = r;
        for (const { b, h: a, t } of Skel.segments(sk, Wd)) {
          const dx = t.x - a.x, dy = t.y - a.y, l2 = dx * dx + dy * dy || 1, u = clamp(((P.x - a.x) * dx + (P.y - a.y) * dy) / l2, 0, 1);
          const dd = Math.hypot(P.x - a.x - dx * u, P.y - a.y - dy * u);
          if (dd < bd) { bd = dd; bi = b.i; }
        }
      }
      if (bi < 0) return false;
      const bone = T.bones[bi], chain = T.chainOf[bone.id], mode = p.shift ? 'move' : 'turn'; // Luke took the Turn / Reach / Stretch / Move switch out (2026-12-07)
      if (mode === 'move') d.kind = 'move';
      else if (mode === 'reach' && chain && bone.id !== T.chains[chain].bones[0]) { d.kind = 'reach'; d.chain = chain; d.e0 = Skel.endOf(sk, Wd, chain); }
      else if (mode === 'reach' && !chain && bone.parent) { d.kind = 'ccd'; d.bi = bi; d.local = Skel.toRest(Wd, bi, P); }
      else if (mode === 'stretch') { d.kind = 'stretch'; d.bone = bone.id; d.pivot = { x: Wd[bi].Hx, y: Wd[bi].Hy }; d.len0 = Math.max(r, Math.hypot(P.x - d.pivot.x, P.y - d.pivot.y)); }
      else { d.kind = 'turn'; d.bone = bone.id; d.chain = chain; d.pivot = { x: Wd[bi].Hx, y: Wd[bi].Hy }; d.ang = Math.atan2(P.y - d.pivot.y, P.x - d.pivot.x); d.acc = 0; }
    }
    this.drag = d;
    return true;
  },
  move(p) {
    const d = this.drag;
    if (!d || (!d.moved && Math.hypot(p.sx - d.start.sx, p.sy - d.start.sy) < 3)) return;
    const rig = d.layer.rig, sk = rig.skel, pose = this.editKey(rig).pose, P = this.toRest(rig, p), pins = this.pinsOf(d.layer);
    if (!d.moved) { d.moved = true; d.r0 = pose.rot[d.bone] || 0; d.t0 = { x: pose.tx || 0, y: pose.ty || 0 }; d.s0 = pose.scl[d.bone] || 1; }
    if (d.kind === 'move') { pose.tx = d.t0.x + P.x - d.P0.x; pose.ty = d.t0.y + P.y - d.P0.y; Skel.applyPins(sk, pose, pins); }
    else if (d.kind === 'turn') {
      const a = Math.atan2(P.y - d.pivot.y, P.x - d.pivot.x);
      d.acc += Bones.wrapAngle(a - d.ang); d.ang = a;
      pose.rot[d.bone] = d.r0 + d.acc;
      Skel.applyPins(sk, pose, pins, d.chain);
    } else if (d.kind === 'reach') {
      Skel.reach(sk, pose, d.chain, { x: d.e0.x + P.x - d.P0.x, y: d.e0.y + P.y - d.P0.y }, d.e0.th);
      Skel.applyPins(sk, pose, pins, d.chain);
    } else if (d.kind === 'ccd') { Skel.ccd(sk, pose, d.bi, d.local, P); Skel.applyPins(sk, pose, pins); }
    else if (d.kind === 'stretch') {
      // pull away from the joint to stretch the part long and thin, push towards it to squash it short and wide
      const st = clamp(d.s0 * Math.hypot(P.x - d.pivot.x, P.y - d.pivot.y) / d.len0, 0.3, 3);
      if (Math.abs(st - 1) < 0.03) delete pose.scl[d.bone]; else pose.scl[d.bone] = st;
    }
    Rig.changed();
  },
  up() {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    const rig = d.layer.rig, sk = rig.skel, pins = this.pinsOf(d.layer), name = (c) => (Skel.T(sk).chains[c] || {}).name || 'It';
    if (d.kind === 'reach' && d.tap && !d.moved) {
      if (pins[d.chain]) { delete pins[d.chain]; UI.toast(name(d.chain) + ' unpinned'); }
      else { pins[d.chain] = Skel.endOf(sk, Skel.world(sk, this.shown(rig)), d.chain); UI.toast(name(d.chain) + ' pinned: it stays put while you pose the rest'); }
      Stage.dirtyOverlay(); Rig.refresh();
      return;
    }
    if (!d.moved) return;
    if (d.chain && pins[d.chain]) pins[d.chain] = Skel.endOf(sk, Skel.world(sk, this.shown(rig)), d.chain);
    Doc.pushChange('Pose character', d.before);
    Rig.changed();
    Rig.refresh();
  },
  cancel() { const d = this.drag; this.drag = null; if (d && d.moved) Doc.restore(d.before); },

  overlay(o, layer) {
    const rig = layer.rig, s = Rig.s(), sk = rig.skel, Wd = Skel.world(sk, this.shown(rig)), pins = this.pinsOf(layer);
    const scr = (q) => { const c = this.toCanvas(rig, q); return Stage.toScreen(c.x, c.y); };
    o.save();
    if (s.showBones !== false) for (const { b, h: a0, t: t0 } of Skel.segments(sk, Wd)) {
      const a = scr(a0), t = scr(t0), L = Math.hypot(t.x - a.x, t.y - a.y) || 1, dx = (t.x - a.x) / L, dy = (t.y - a.y) / L, w = Math.min(L * 0.15, 8), m = { x: a.x + dx * L * 0.2, y: a.y + dy * L * 0.2 };
      o.beginPath(); o.moveTo(a.x, a.y); o.lineTo(m.x - dy * w, m.y + dx * w); o.lineTo(t.x, t.y); o.lineTo(m.x + dy * w, m.y - dx * w); o.closePath();
      o.globalAlpha = 0.5; o.fillStyle = b.color; o.fill(); o.globalAlpha = 0.9; o.strokeStyle = '#fff'; o.lineWidth = 1.5; o.stroke(); o.globalAlpha = 1;
    }
    for (const c of Object.keys(Skel.T(sk).chains)) {
      const pin = pins[c];
      if (s.showBones === false && !pin) continue;
      const e = scr(Skel.endOf(sk, Wd, c));
      o.beginPath(); o.arc(e.x, e.y, 6, 0, TAU); o.fillStyle = pin ? '#e94b4b' : '#f08a24'; o.fill(); o.lineWidth = 2; o.strokeStyle = '#fff'; o.stroke();
      if (pin) {
        const q = scr(pin);
        o.beginPath(); o.moveTo(q.x, q.y); o.lineTo(q.x + 9, q.y - 16); o.lineWidth = 3; o.strokeStyle = '#d93b3b'; o.stroke();
        o.beginPath(); o.arc(q.x + 10, q.y - 18, 6, 0, TAU); o.fillStyle = '#e94b4b'; o.fill(); o.lineWidth = 2; o.strokeStyle = '#fff'; o.stroke();
      }
    }
    const rp = scr({ x: Wd[0].Hx, y: Wd[0].Hy });
    o.beginPath(); o.arc(rp.x, rp.y, 9, 0, TAU); o.fillStyle = '#6a4fd8'; o.fill(); o.lineWidth = 3; o.strokeStyle = '#fff'; o.stroke();
    o.beginPath(); o.moveTo(rp.x - 4.5, rp.y); o.lineTo(rp.x + 4.5, rp.y); o.moveTo(rp.x, rp.y - 4.5); o.lineTo(rp.x, rp.y + 4.5); o.lineWidth = 2; o.stroke();
    o.restore();
  },

  /* ---------- Rig tool settings for a bendy character ---------- */
  renderOptions(el, layer) {
    const rig = layer.rig, T = Skel.T(rig.skel);
    const btn = (label, ic, fn, extra = {}) => h('button', { class: 'btn small', onclick: fn, ...extra }, icon(ic), label);
    el.append(h('div', { class: 'rig-part-head' }, h('b', null, rig.name), h('span', null, Doc.partsOf(layer).length + ' parts, ' + T.bones.length + ' bones')),
      h('div', { class: 'setting-actions' }, btn('Open in the Character Rigger', 'figure', () => Rigger.open(layer)), btn('Save to Characters', 'download', () => Characters.saveLayer(layer))));
    // how far bending spreads along a part: a little = stiff joints, a lot = rubber hose
    // live while dragging; one undo step when you let go
    let before = null;
    const bendy = UI.slider({ label: 'Bendy', min: 0, max: 150, value: Math.round((rig.soft ?? 0.5) * 100), fmt: (v) => v + '%',
      onInput: (v) => { if (!before) before = Doc.snap(); rig.soft = v / 100; Rig.changed(); } });
    bendy.querySelector('input').addEventListener('change', () => { if (before) { Doc.pushChange('Bendy', before); before = null; } });
    el.append(bendy);
  },
};
