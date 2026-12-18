'use strict';
/* Reference photo: a picture to draw from. It is never part of the drawing and never exported.
   - Side by side: the photo in its own panel next to the paper (drag to look around, wheel or pinch to zoom).
   - Trace: the photo shows through the paper, see-through, under the drawing (or over it). "Move photo" lines it up.
   Saved with the animation: p.ref = { blob, mode: 'side' | 'trace', opacity, above, x, y, s, hidden }, plus
   p.ref.image (a canvas, made when loading; not saved). x, y, s place it on the paper (s = 1 fits the paper). */
const Reference = {
  side: { zoom: 1, x: 0, y: 0 }, // the side panel's own view of the photo

  get r() { return Doc.p && Doc.p.ref && Doc.p.ref.image ? Doc.p.ref : null; },

  init() {
    this.btn = h('button', { class: 'chip', id: 'btn-ref', title: 'Reference photo: draw from a picture, side by side or traced', 'aria-label': 'Reference photo',
      onclick: (e) => this.menu(e.currentTarget) }, icon('image'), h('span', { class: 'lb-t' }, 'Photo'));
    $('#btn-layers').before(this.btn);
    this.panel = h('aside', { id: 'refside', class: 'hidden', 'aria-label': 'Reference photo' },
      h('div', { class: 'ref-head' }, h('b', null, 'Reference'),
        h('button', { class: 'ib', title: 'Show the whole photo', onclick: () => this.fitSide() }, icon('fit')),
        h('button', { class: 'ib', title: 'Trace it instead (see it through the paper)', onclick: () => this.set('mode', 'trace') }, icon('layers')),
        h('button', { class: 'ib', title: 'Hide the photo', onclick: () => this.set('hidden', true) }, icon('close'))),
      (this.sideCanvas = h('canvas', { class: 'ref-canvas' })));
    $('#stage').after(this.panel);
    this.sideEvents();
    new ResizeObserver(() => this.drawSide()).observe(this.panel);
    Bus.on('project', () => { this.side = { zoom: 1, x: 0, y: 0 }; this.sync(); });
  },

  /* ---------- the photo ---------- */
  async choose() {
    const [file] = await pickFiles('image/*');
    if (file) await this.use(file);
  },
  async use(file, mode = null) { // mode: 'side' | 'trace' (none: as it was)
    if (!file || !Doc.p) return;
    let image;
    try { image = await blobToCanvas(file); } catch (e) { UI.alert('That photo could not be opened', 'Try a JPG or PNG picture.'); return; }
    const old = Doc.p.ref;
    Doc.p.ref = { blob: file, image, mode: mode || (old ? old.mode : 'side'), opacity: old ? old.opacity : 0.4, above: old ? old.above : false, x: 0, y: 0, s: 1, hidden: false };
    this.side = { zoom: 1, x: 0, y: 0 };
    this.changed();
    UI.toast(Doc.p.ref.mode === 'side' ? 'Photo shown next to your paper. Switch to Trace to see it through the paper.' : 'Photo shown through your paper. Draw over it!', 3600);
  },
  remove() { if (!Doc.p) return; Doc.p.ref = null; if (Tools.id === 'refmove') Tools.set(Tools.prev || 'brush'); this.changed(); },
  set(key, value) {
    if (!this.r) return;
    this.r[key] = value;
    if (key === 'mode' || key === 'hidden') { if (key === 'mode') this.r.hidden = false; if (Tools.id === 'refmove' && (this.r.mode !== 'trace' || this.r.hidden)) Tools.set(Tools.prev || 'brush'); }
    this.changed();
  },
  changed() { Doc.markDirty(); this.sync(); },
  sync() {
    const r = this.r, side = !!r && !r.hidden && r.mode === 'side';
    this.btn.classList.toggle('on', !!r && !r.hidden);
    this.panel.classList.toggle('hidden', !side);
    if (side) this.drawSide();
    Stage.dirty();
  },

  /* ---------- trace: through the paper ---------- */
  /* Where the photo sits on the paper, in drawing pixels. */
  rect() {
    const r = this.r, p = Doc.p, f = fitRect(r.image.width, r.image.height, p.width, p.height, 'contain');
    const w = f.w * r.s, hh = f.h * r.s;
    return { x: p.width / 2 + r.x - w / 2, y: p.height / 2 + r.y - hh / 2, w, h: hh };
  },
  /* Called while drawing the stage only (never exports): above = after the layers. */
  drawTrace(ctx, above) {
    const r = this.r;
    if (!r || r.hidden || r.mode !== 'trace' || !!r.above !== above) return;
    const b = this.rect();
    ctx.save();
    ctx.globalAlpha = r.opacity; ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(r.image, b.x, b.y, b.w, b.h);
    ctx.restore();
  },

  /* ---------- side by side ---------- */
  fitSide() { this.side = { zoom: 1, x: 0, y: 0 }; this.drawSide(); },
  drawSide() {
    const r = this.r, c = this.sideCanvas;
    if (!r || this.panel.classList.contains('hidden')) return;
    const dpr = window.devicePixelRatio || 1, W = Math.max(1, c.clientWidth), H = Math.max(1, c.clientHeight);
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const x = c.getContext('2d'), s = this.side, f = fitRect(r.image.width, r.image.height, W - 16, H - 16, 'contain');
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, c.width, c.height);
    x.setTransform(dpr * s.zoom, 0, 0, dpr * s.zoom, dpr * (W / 2 + s.x), dpr * (H / 2 + s.y));
    x.imageSmoothingQuality = 'high';
    x.drawImage(r.image, -f.w / 2, -f.h / 2, f.w, f.h);
  },
  sideEvents() {
    const c = this.sideCanvas, pts = new Map();
    let last = null;
    const zoomAt = (k, cx, cy) => {
      const s = this.side, r = c.getBoundingClientRect(), px = cx - r.left - r.width / 2, py = cy - r.top - r.height / 2;
      const nz = clamp(s.zoom * k, 0.2, 20), kk = nz / s.zoom;
      s.x = px - (px - s.x) * kk; s.y = py - (py - s.y) * kk; s.zoom = nz;
      this.drawSide();
    };
    c.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY); }, { passive: false });
    // With the Color picker tool, one finger or the Pencil on the side photo picks its colour (Luke, 2026-12-18);
    // two fingers still move and zoom it. Otherwise one finger moves it as before.
    let picking = null;
    const pick = (e) => {
      const r = c.getBoundingClientRect(), k = c.width / r.width;
      const x = Math.floor((e.clientX - r.left) * k), y = Math.floor((e.clientY - r.top) * k);
      if (x < 0 || y < 0 || x >= c.width || y >= c.height) return;
      const d = c.getContext('2d').getImageData(x, y, 1, 1).data;
      if (d[3] >= 8) ColorPicker.set(Color.rgbToHex(d[0], d[1], d[2]));
    };
    const endPick = (keep) => {
      picking = null;
      if (!keep) return;
      ColorPicker.addRecent(Prefs.d.color);
      if (Prefs.tool('pick').back && Tools.prev && Tools.prev !== 'pick') Tools.set(Tools.prev);
    };
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); last = null;
      if (picking !== null) endPick(false); // a second finger: zoom instead
      else if (pts.size === 1 && Tools.id === 'pick') { picking = e.pointerId; pick(e); }
    });
    c.addEventListener('pointermove', (e) => {
      if (e.pointerId === picking) { pick(e); return; }
      if (!pts.has(e.pointerId)) return;
      const prev = pts.get(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1) { this.side.x += e.clientX - prev.x; this.side.y += e.clientY - prev.y; this.drawSide(); return; }
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y), m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (last) { this.side.x += m.x - last.m.x; this.side.y += m.y - last.m.y; zoomAt(d / (last.d || d), m.x, m.y); }
      last = { d, m };
    });
    const end = (e) => { pts.delete(e.pointerId); last = null; if (e.pointerId === picking) endPick(e.type === 'pointerup'); };
    c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
    c.addEventListener('dblclick', () => this.fitSide());
    for (const t of ['touchstart', 'touchmove']) c.addEventListener(t, (e) => e.preventDefault(), { passive: false });
  },

  /* ---------- the Photo button's panel ---------- */
  menu(anchor) {
    if (!Doc.p) return;
    if (UI.floatOpenFor(anchor)) { UI.closeFloat(); return; }
    const r = this.r, box = h('div', { class: 'ref-pop' });
    const redo = () => { UI.closeFloat(); this.menu(anchor); };
    // the app's own library first and big (Luke, 2026-12-16: he couldn't find it under its old name, My Pictures)
    box.append(h('button', { class: 'primary', onclick: () => { UI.closeFloat(); Pictures.open(); } }, icon('folder'), 'In-app photo library'));
    if (!r) {
      box.append(h('p', null, 'Add a photo to draw from. Put it next to your paper, or see it through the paper and trace it. It is never part of your animation.'),
        h('button', { class: 'btn', onclick: () => { UI.closeFloat(); this.choose(); } }, icon('image'), 'Choose from this device…'));
    } else {
      const t = h('canvas', { class: 'ref-thumb', width: 120, height: 80 }), tx = t.getContext('2d'), f = fitRect(r.image.width, r.image.height, 120, 80, 'contain');
      tx.drawImage(r.image, f.x, f.y, f.w, f.h);
      box.append(t,
        UI.seg({ options: [['side', 'Side by side'], ['trace', 'Trace']], value: r.mode, cls: 'labels', onChange: (v) => { this.set('mode', v); redo(); } }));
      if (r.mode === 'trace') {
        box.append(
          UI.slider({ label: 'See-through', min: 5, max: 95, value: Math.round(r.opacity * 100), fmt: (v) => v + '%', onInput: (v) => { r.opacity = v / 100; Stage.dirty(); Doc.markDirty(); } }),
          UI.slider({ label: 'Size', min: 10, max: 400, value: Math.round(r.s * 100), fmt: (v) => v + '%', onInput: (v) => { r.s = v / 100; Stage.dirty(); Doc.markDirty(); } }),
          UI.toggle({ label: 'Show it over my drawing (instead of under)', value: !!r.above, onChange: (v) => this.set('above', v) }),
          h('div', { class: 'setting-actions' },
            h('button', { class: 'btn small', onclick: () => { UI.closeFloat(); Tools.set('refmove'); UI.toast('Drag the photo to move it. Pick a drawing tool when it lines up.', 3600); } }, icon('hand'), 'Move photo'),
            h('button', { class: 'btn small', onclick: () => { Object.assign(r, { x: 0, y: 0, s: 1 }); this.changed(); redo(); } }, icon('fit'), 'Fit to paper')));
      }
      box.append(h('div', { class: 'setting-actions' },
        h('button', { class: 'btn small', onclick: () => { this.set('hidden', !r.hidden); redo(); } }, icon(r.hidden ? 'eye' : 'eye-off'), r.hidden ? 'Show photo' : 'Hide photo'),
        h('button', { class: 'btn small', onclick: () => { UI.closeFloat(); this.choose(); } }, icon('image'), 'Other photo…'),
        h('button', { class: 'btn small', onclick: () => { UI.closeFloat(); this.remove(); UI.toast('Photo removed'); } }, icon('trash'), 'Remove')));
    }
    UI.popover(anchor, box, 'ref-pop-wrap');
  },
};

/* Move photo: drag the traced photo into place (a tool with no button: the Photo panel turns it on). */
Tools.def({
  id: 'refmove', name: 'Move photo', icon: 'hand', key: '', hidden: true,
  down(p) { const r = Reference.r; if (!r) return; this.d = { x: p.x, y: p.y, rx: r.x, ry: r.y }; },
  move(p) { const r = Reference.r, d = this.d; if (!r || !d) return; r.x = d.rx + p.x - d.x; r.y = d.ry + p.y - d.y; Stage.dirty(); },
  up() { if (this.d) { this.d = null; Doc.markDirty(); } },
  cancel() { this.d = null; },
});
