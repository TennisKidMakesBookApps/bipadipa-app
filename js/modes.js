'use strict';
/* What an animation is made for. A mode sets the canvas shape and size, what Export suggests, and
   the "safe area" guide (the part of a tall video that the app's buttons and captions don't cover).
   safe = [left, top, right, bottom] margins as parts of the width / height (approximate). */
const MODES = [
  { id: 'youtube', name: 'YouTube video', w: 1920, h: 1080, kind: 'video', note: 'Wide' },
  { id: 'shorts', name: 'YouTube Shorts', w: 1080, h: 1920, kind: 'video', note: 'Tall, up to 3 minutes', maxSec: 180, app: 'YouTube', safe: [0.06, 0.1, 0.17, 0.25] },
  { id: 'tiktok', name: 'TikTok', w: 1080, h: 1920, kind: 'video', note: 'Tall', app: 'TikTok', safe: [0.06, 0.08, 0.13, 0.22] },
  { id: 'reels', name: 'Instagram Reels', w: 1080, h: 1920, kind: 'video', note: 'Tall', app: 'Instagram', safe: [0.06, 0.1, 0.12, 0.2] },
  { id: 'square', name: 'Square video', w: 1080, h: 1080, kind: 'video', note: 'Square' },
  { id: 'gif', name: 'GIF or sticker', w: 512, h: 512, kind: 'gif', note: 'Small and loops' },
  { id: 'pixel', name: 'Pixel art', w: 128, h: 128, kind: 'pixel', note: 'Big chunky pixels', scale: 4 },
];

const Modes = {
  get(id) { return MODES.find((m) => m.id === id) || null; },
  of(p = Doc.p) { return p ? this.get(p.mode) : null; },
  label(p = Doc.p) { const m = this.of(p); return m ? m.name : p.width + ' × ' + p.height; },
  sameShape(w1, h1, w2, h2) { return Math.abs(w1 / h1 - w2 / h2) <= 0.005 * (w1 / h1); },
  shapeWord(w, hh) { const r = w / hh; return r > 1.05 ? 'wide' : r < 0.95 ? 'tall' : 'square'; },
  exportFormat(p = Doc.p) { const m = this.of(p); return m && m.kind !== 'video' ? 'gif' : 'video'; },
  /* Where to keep important things, in canvas pixels (null when the mode has no safe area). */
  safeRect(p = Doc.p) {
    const m = this.of(p);
    if (!m || !m.safe) return null;
    const [l, t, r, b] = m.safe;
    return { x: p.width * l, y: p.height * t, w: p.width * (1 - l - r), h: p.height * (1 - t - b) };
  },

  /* A small picture of the shape: a box with the mode's mark inside. */
  glyph(w, hh, kind, box = 26) {
    const k = box / Math.max(w, hh);
    return h('span', { class: 'mg ' + (kind || 'custom') }, h('i', { style: { width: Math.max(8, Math.round(w * k)) + 'px', height: Math.max(8, Math.round(hh * k)) + 'px' } }));
  },
  /* Grid of mode cards. value: a mode id or 'custom'. */
  cards({ value, onPick, current }) {
    const grid = h('div', { class: 'modes', role: 'radiogroup' });
    const all = [...MODES.map((m) => ({ id: m.id, name: m.name, sub: `${m.w} × ${m.h}, ${m.note.toLowerCase()}`, g: this.glyph(m.w, m.h, m.kind) })),
      { id: 'custom', name: 'Your own size', sub: 'Any size you like', g: this.glyph(4, 3, 'custom') }];
    for (const it of all) {
      const b = h('button', { class: 'mode' + (it.id === value ? ' on' : ''), role: 'radio', 'aria-checked': String(it.id === value), dataset: { mode: it.id } },
        it.g, h('span', null, h('b', null, it.name), h('small', null, it.sub)),
        it.id === current ? h('span', { class: 'now' }, 'Now') : null);
      b.addEventListener('click', () => { this.mark(grid, it.id); onPick(it.id); });
      grid.append(b);
    }
    return grid;
  },
  mark(grid, id) {
    $$('.mode', grid).forEach((b) => { const on = b.dataset.mode === id; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
  },

  /* ---------- switching an animation to another mode (resizes the drawings automatically) ---------- */
  chooseDialog() {
    const p = Doc.p;
    if (Selection.floating) Selection.commit();
    Player.stop();
    const cur = p.mode || 'custom';
    const st = { id: cur, how: 'fit' };
    const details = h('div', { class: 'mode-details' });
    let okBtn = null;
    const draw = () => {
      details.textContent = '';
      const m = this.get(st.id);
      if (okBtn) { okBtn.disabled = st.id === cur && cur !== 'custom'; okBtn.textContent = st.id === 'custom' ? 'Choose a size…' : 'Switch to ' + (m ? m.name : ''); }
      if (st.id === 'custom') { details.append(h('p', null, 'Pick any width and height in pixels on the next screen.')); return; }
      if (st.id === cur) { details.append(h('p', null, `This animation is already made for ${m.name}.`)); return; }
      if (m.w === p.width && m.h === p.height) { details.append(h('p', null, `The size stays ${m.w} × ${m.h}. Only the guides and export settings change.`)); return; }
      if (this.sameShape(p.width, p.height, m.w, m.h)) {
        details.append(h('p', null, `Your drawings will be resized from ${p.width} × ${p.height} to ${m.w} × ${m.h} automatically. Nothing is cut off.`));
        return;
      }
      const from = this.shapeWord(p.width, p.height), to = this.shapeWord(m.w, m.h);
      details.append(h('p', null, `${m.name} is ${to} and this animation is ${from}, so your drawings will be resized automatically. How should they fit?`));
      details.append(this.fitChoices(m.w, m.h, st.how, (v) => { st.how = v; }));
    };
    const cards = this.cards({ value: st.id, current: cur, onPick: (id) => { st.id = id; draw(); } });
    const mdl = UI.modal({
      title: 'What is this animation for?', cls: 'wide',
      body: h('div', { style: 'display:flex;flex-direction:column;gap:16px' }, cards, details),
      buttons: [{ label: 'Cancel' }, { label: 'Switch', primary: true, onClick: () => {
        if (st.id === 'custom') { setTimeout(() => Editor.resizeDialog(), 0); return; }
        this.apply(st.id, st.how);
      } }],
    });
    okBtn = $('.m-foot .primary', mdl.el);
    draw();
  },
  /* Three ways to fit the drawings into the new shape, each with a preview of the current frame. */
  fitChoices(tw, th, value, onChange) {
    const p = Doc.p;
    const art = Render.frame(Doc.frame, { scale: Math.min(1, 480 / Math.max(p.width, p.height)), transparent: true });
    const opts = [['fit', 'Fit everything', 'Nothing is cut off. Adds empty space.'], ['fill', 'Fill the screen', 'Bigger, but the edges are cut off.'], ['keep', 'Keep the same size', 'Drawings stay as they are, in the middle.']];
    const wrap = h('div', { class: 'fit-opts', role: 'radiogroup' });
    for (const [v, label, sub] of opts) {
      const k = Math.min(150 / tw, 116 / th);
      const c = h('canvas', { width: Math.round(tw * k * 2), height: Math.round(th * k * 2), class: p.bg.transparent ? 'checker' : '', style: { width: Math.round(tw * k) + 'px', height: Math.round(th * k) + 'px' } });
      this.preview(c, tw, th, v, art);
      const b = h('button', { class: 'fit-opt' + (v === value ? ' on' : ''), role: 'radio', 'aria-checked': String(v === value), dataset: { how: v } },
        h('span', { class: 'pv' }, c), h('b', null, label), h('small', null, sub));
      b.addEventListener('click', () => {
        $$('.fit-opt', wrap).forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
        onChange(v);
      });
      wrap.append(b);
    }
    return wrap;
  },
  /* What the current frame would look like at tw×th. art = the frame's layers (no background), any scale. */
  preview(c, tw, th, how, art) {
    const p = Doc.p, x = c.getContext('2d'), k = c.width / tw;
    x.clearRect(0, 0, c.width, c.height);
    x.save();
    x.scale(k, k);
    if (!p.bg.transparent) { x.fillStyle = p.bg.color; x.fillRect(0, 0, tw, th); }
    if (p.bg.image) { const r = fitRect(p.bg.image.width, p.bg.image.height, tw, th, p.bg.fit); x.drawImage(p.bg.image, r.x, r.y, r.w, r.h); }
    const r = how === 'keep' ? { x: (tw - p.width) / 2, y: (th - p.height) / 2, w: p.width, h: p.height } : fitRect(p.width, p.height, tw, th, how === 'fill' ? 'cover' : 'contain');
    x.imageSmoothingQuality = 'high';
    x.drawImage(art, r.x, r.y, r.w, r.h);
    x.restore();
  },
  apply(id, how = 'fit') {
    const p = Doc.p, m = this.get(id);
    if (!m) return;
    const resized = m.w !== p.width || m.h !== p.height;
    Doc.setMode(id, how);
    UI.toast(`Now made for ${m.name}${resized ? ` (${m.w} × ${m.h})` : ''}. Ctrl+Z undoes it.`, 3200);
  },
};
