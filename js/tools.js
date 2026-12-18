'use strict';
/* Drawing tools. Each tool gets pointer events in project coordinates:
   p = { x, y, sx, sy (screen), pressure, type ('mouse'|'pen'|'touch'), shift, alt, ctrl } */
const Tools = {
  defs: {}, order: [],
  id: 'brush', prev: 'brush',
  strokeActive: false, strokeAlpha: 1, strokeMode: 'source-over',

  get cur() { return this.defs[this.id]; },
  def(t) { this.defs[t.id] = t; this.order.push(t.id); },
  set(id) {
    if (!this.defs[id] || id === this.id) return;
    if (Selection.floating) Selection.commit();
    this.cancelActive();
    if (this.id !== 'pick' && this.id !== 'none') this.prev = this.id;
    this.id = id;
    Prefs.d.tool = id;
    // brush, bucket, shapes and text each keep the colour they had last time
    if (this.COLOR_TOOLS.has(id)) {
      const mine = (Prefs.d.toolColors || (Prefs.d.toolColors = {}))[id];
      if (!mine) Prefs.d.toolColors[id] = Prefs.d.color;
      else if (mine !== Prefs.d.color) { Prefs.d.color = mine; Bus.emit('color', mine); }
    }
    Prefs.save();
    Bus.emit('tool', id);
    Stage.dirty();
  },
  /* No tool picked (Luke, 2026-12-07): tapping the picked tool again deselects it; nothing is highlighted and the
     pen draws nothing until a tool is picked again. */
  none() { this.set('none'); },
  COLOR_TOOLS: new Set(['brush', 'fill', 'shape', 'text']),
  isPaint() { return this.id === 'brush' || this.id === 'eraser' || this.id === 'fill'; },
  isTapTool() {
    if (Selection.floating) return false;
    return this.id === 'text' || (this.id === 'fill' && Prefs.tool('fill').mode !== 'lasso')
      || (this.id === 'select' && Prefs.tool('select').mode === 'wand');
  },
  down(p) { if (Selection.floating && Selection.pointerDown(p)) return; this.cur.down && this.cur.down(p); },
  move(p) { if (Selection.drag) { Selection.pointerMove(p); return; } this.cur.move && this.cur.move(p); },
  up(p) { if (Selection.drag) { Selection.pointerUp(p); return; } this.cur.up && this.cur.up(p); },
  hover(p) { this.cur.hover && this.cur.hover(p); },
  cancelActive() {
    Stage.pendingTouch = null;
    const t = this.cur;
    if (t && t.cancel) t.cancel();
  },
  drawOverlay(o) { const t = this.cur; if (t.overlay) t.overlay(o); },
  drawCursor(o, hv) {
    const t = this.cur;
    if (!t.cursorSize || Selection.floating) return;
    const r = (t.cursorSize() * Stage.zoom) / 2;
    o.save();
    if (r < 3) {
      o.strokeStyle = 'rgba(0,0,0,.7)'; o.lineWidth = 1;
      o.beginPath(); o.moveTo(hv.sx - 6, hv.sy); o.lineTo(hv.sx + 6, hv.sy); o.moveTo(hv.sx, hv.sy - 6); o.lineTo(hv.sx, hv.sy + 6); o.stroke();
    } else {
      o.lineWidth = 1;
      o.strokeStyle = 'rgba(0,0,0,.55)'; o.beginPath(); o.arc(hv.sx, hv.sy, r + 0.5, 0, TAU); o.stroke();
      o.strokeStyle = 'rgba(255,255,255,.85)'; o.beginPath(); o.arc(hv.sx, hv.sy, Math.max(0.5, r - 0.5), 0, TAU); o.stroke();
    }
    o.restore();
  },
  canDraw() {
    const l = Doc.layer;
    if (l.kind === 'group' && !l.rig) {
      // a group draws on its top visible layer inside it (the one you see on top)
      const shown = (x) => { const a = Doc.ancestors(x); return a.slice(0, a.indexOf(l)).every((g) => g.visible); }; // groups between it and l
      const top = Doc.p.layers.slice().reverse().find((x) => x.kind !== 'group' && Doc.isUnder(x, l) && x.visible && !x.locked && shown(x));
      if (!top) { UI.toast(`Nothing in "${l.name}" can be drawn on: its layers are hidden or locked.`); return false; }
      if (!l.visible) { UI.toast(`"${l.name}" is hidden. Show it to draw on it.`); return false; }
      Doc.go(Doc.fi, Doc.p.layers.indexOf(top));
      return this.canDraw();
    }
    if (l.kind === 'group') { UI.toast(`"${l.name}" is a character. Pose it with the Rig tool, or pick one of its layers to draw on.`); return false; }
    if (l.rig) { UI.toast(`"${l.name}" is a character. Pose it with the Rig tool, or pick another layer to draw on.`); return false; }
    if (!l.visible) { UI.toast(`"${l.name}" is hidden. Show it to draw on it.`); return false; }
    if (l.locked) { UI.toast(`"${l.name}" is locked. Unlock it to draw on it.`); return false; }
    BoneRig.noteDrawing(l);
    return true;
  },
  beginStroke(alpha, mode) { this.strokeActive = true; this.strokeAlpha = alpha; this.strokeMode = mode; },
  /* While a stroke follows the ruler, the cursor sits on the line (not where the mouse is) until you let go. */
  lock: null,
  lockTo(guide, at) {
    if (!this.lock) Stage.over.classList.add('locked');
    this.lock = { guide, at };
    Stage.dirtyOverlay();
  },
  endStroke() {
    if (this.lock) { this.lock = null; Stage.over.classList.remove('locked'); Stage.dirtyOverlay(); }
    this.strokeActive = false;
    const s = Stage.sx;
    s.setTransform(1, 0, 0, 1, 0, 0); s.globalAlpha = 1; s.globalCompositeOperation = 'source-over';
    s.clearRect(0, 0, Stage.stroke.width, Stage.stroke.height);
  },
  /* Quick colour pick (right-click / Alt-click). */
  pickAt(p) {
    const W = Doc.p.width, H = Doc.p.height, x = Math.floor(p.x), y = Math.floor(p.y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const d = Render.pixel(x, y, Prefs.tool('pick').sample === 'layer');
    if (d[3] < 8) return;
    ColorPicker.set(Color.rgbToHex(d[0], d[1], d[2]));
  },
};

/* Merge a stroke canvas into the current layer and record it for undo. */
function commitCanvas(src, rect, alpha, mode, label) {
  const p = Doc.p, r = rectClip(rect, p.width, p.height);
  if (!r) return;
  const frame = Doc.frame, layer = Doc.layer, cell = Doc.editCell(frame, layer);
  const x = cell.canvas.getContext('2d');
  const before = x.getImageData(r.x, r.y, r.w, r.h);
  x.save();
  x.globalAlpha = alpha; x.globalCompositeOperation = mode;
  x.drawImage(src, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
  x.restore();
  const after = x.getImageData(r.x, r.y, r.w, r.h);
  pushPatch(label, frame, layer, cell, r, before, after);
  Doc.touch(cell, frame);
  ColorPicker.addRecent(Prefs.d.color);
}

/* ---------- brush & eraser ---------- */
function paintTool(id, name, ic, key, erase) {
  return {
    id, name, icon: ic, key, stroke: null, last: null, line: null,
    s() { return Prefs.tool(id); },
    // while drawing, the circle is the size the line is being drawn at (pressure changes it)
    cursorSize() { const st = this.line ? this.line.stroke : this.stroke; return Tools.strokeActive && st ? st.liveSize() : this.s().size; },
    down(p) {
      if (!Tools.canDraw()) return;
      const s = this.s(), types = erase ? ERASER_TYPES : BRUSH_TYPES;
      // With the ruler on, the stroke follows its shape (at whatever size the stroke starts).
      this.guide = Ruler.assists() ? Ruler.follow(p) : null;
      const o = {
        type: types[s.type] || Object.values(types)[0], size: s.size, color: erase ? '#000' : Prefs.d.color,
        smoothing: this.guide ? 0 : s.smoothing, pressure: s.pressure, sym: Prefs.d.symmetry, W: Doc.p.width, H: Doc.p.height,
      };
      Tools.beginStroke(s.opacity, erase ? 'destination-out' : Doc.layer.alphaLock ? 'source-atop' : 'source-over');
      this.line = null;
      const shiftLine = p.shift && this.last && this.lastFrame === Doc.frame;
      // A brush line that starts or ends on another line's end joins it smoothly (joins.js).
      if (!erase && !this.guide && !shiftLine && (Joins.on() || Joins.snapOn())) this.line = Joins.begin(o, s, p); // starts the stroke itself
      this.stroke = this.line ? this.line.stroke : new Stroke(Stage.sx, o);
      if (this.guide) { p = this.guide.first; this.stroke.begin(p); Tools.lockTo(this.guide, p); }
      else if (shiftLine) this.stroke.line(this.last, p);
      else if (!this.line) this.stroke.begin(p);
      this.end = p;
      Stage.dirty();
    },
    move(p) {
      if (!this.stroke) return;
      if (this.line) { this.line.add(p); this.end = p; Stage.dirty(); return; }
      const pts = this.guide ? this.guide.points(p) : [p];
      for (const q of pts) this.stroke.add(q);
      if (pts.length) this.end = pts[pts.length - 1];
      if (this.guide) Tools.lockTo(this.guide, this.end);
      Stage.dirty();
    },
    up(p) {
      if (!this.stroke) return;
      if (this.line) {
        this.line.finish(p); // may redraw the line so its ends land exactly on the lines it meets
        this.line.commit(name);
      } else {
        if (this.guide) { this.move(p); p = this.end; }
        this.stroke.end(p);
        commitCanvas(Stage.stroke, this.stroke.rect(), Tools.strokeAlpha, Tools.strokeMode, name);
      }
      Tools.endStroke();
      this.stroke = this.line = null;
      this.last = { x: p.x, y: p.y, pressure: p.pressure };
      this.lastFrame = Doc.frame;
      Stage.dirty();
    },
    cancel() {
      if (!this.stroke) return;
      if (this.line) this.line.cancel(); // puts back a line that was being redrawn with this one
      this.stroke = this.line = null;
      Tools.endStroke();
      Stage.dirty();
    },
  };
}
Tools.def(paintTool('brush', 'Brush', 'brush', 'b', false));
Tools.def(paintTool('eraser', 'Eraser', 'eraser', 'e', true));

/* ---------- lasso / selection ---------- */
Tools.def({
  id: 'select', name: 'Lasso', icon: 'lasso', key: 'l',
  down(p) {
    const s = Prefs.tool('select');
    if (s.mode === 'wand') {
      if (Tools.canDraw() && !Selection.fromWand(p)) UI.toast('Nothing to select there');
      return;
    }
    if (!Tools.canDraw()) return;
    if (s.mode === 'rect') this.r0 = { x: p.x, y: p.y }, this.r1 = this.r0;
    else this.pts = [{ x: p.x, y: p.y }];
    this.active = true;
  },
  move(p) {
    if (!this.active) return;
    if (this.pts) {
      const l = this.pts[this.pts.length - 1];
      if (Math.hypot(p.x - l.x, p.y - l.y) * Stage.zoom > 2) this.pts.push({ x: p.x, y: p.y });
    } else {
      this.r1 = p.shift ? { x: this.r0.x + Math.sign(p.x - this.r0.x) * Math.max(Math.abs(p.x - this.r0.x), Math.abs(p.y - this.r0.y)), y: this.r0.y + Math.sign(p.y - this.r0.y) * Math.max(Math.abs(p.x - this.r0.x), Math.abs(p.y - this.r0.y)) } : { x: p.x, y: p.y };
    }
    Stage.dirtyOverlay();
  },
  up() {
    if (!this.active) return;
    const pts = this.pts, r0 = this.r0, r1 = this.r1;
    this.cancel();
    const ok = pts ? Selection.fromPath(pts) : Selection.fromRect(r0, r1);
    if (!ok && pts && pts.length > 3) UI.toast('Draw a loop around what you want to move');
  },
  cancel() { this.active = false; this.pts = null; this.r0 = this.r1 = null; Stage.dirtyOverlay(); },
  overlay(o) {
    if (!this.active) return;
    const path = this.pts ? this.pts : [this.r0, { x: this.r1.x, y: this.r0.y }, this.r1, { x: this.r0.x, y: this.r1.y }];
    const sp = path.map((q) => Stage.toScreen(q.x, q.y));
    o.save(); o.lineWidth = 1.5;
    const draw = () => { o.beginPath(); sp.forEach((q, i) => (i ? o.lineTo(q.x, q.y) : o.moveTo(q.x, q.y))); if (!this.pts) o.closePath(); o.stroke(); };
    o.strokeStyle = 'rgba(0,0,0,.75)'; draw();
    o.strokeStyle = '#fff'; o.setLineDash([6, 5]); draw();
    o.restore();
  },
});

/* ---------- fill ---------- */
Tools.def({
  id: 'fill', name: 'Fill', icon: 'bucket', key: 'g',
  down(p) {
    if (!Tools.canDraw()) return;
    const s = Prefs.tool('fill');
    if (s.mode === 'lasso') { this.pts = [{ x: p.x, y: p.y }]; Tools.beginStroke(s.opacity, Doc.layer.alphaLock ? 'source-atop' : 'source-over'); return; }
    const P = Doc.p, W = P.width, H = P.height, X = Math.floor(p.x), Y = Math.floor(p.y);
    if (X < 0 || Y < 0 || X >= W || Y >= H) return;
    const frame = Doc.frame, layer = Doc.layer, cell = Doc.editCell(frame, layer), cx = cell.canvas.getContext('2d');
    const src = s.sample === 'layer' ? cx.getImageData(0, 0, W, H) : Render.layersImageData(frame);
    // Tapping an area that already has this colour changes nothing (each tap used to spread it a little further).
    const seed = (Y * W + X) * 4, color0 = Color.hexToRgb(Prefs.d.color);
    if (src.data[seed + 3] > 245 && Math.abs(src.data[seed] - color0.r) < 3 && Math.abs(src.data[seed + 1] - color0.g) < 3 && Math.abs(src.data[seed + 2] - color0.b) < 3 && s.opacity >= 1) return;
    const res = Fill.region(src.data, W, H, X, Y, s.tolerance, s.gap, s.expand);
    if (!res) return;
    const b = res.bbox;
    const before = cx.getImageData(b.x, b.y, b.w, b.h);
    const after = new ImageData(new Uint8ClampedArray(before.data), b.w, b.h);
    const color = Color.hexToRgb(Prefs.d.color);
    if (layer.alphaLock) {
      for (let y = 0; y < b.h; y++) {
        const row = (b.y + y) * W + b.x;
        for (let x = 0; x < b.w; x++) {
          const i = (y * b.w + x) * 4;
          if (!res.mask[row + x] || !after.data[i + 3]) continue;
          after.data[i] += (color.r - after.data[i]) * s.opacity;
          after.data[i + 1] += (color.g - after.data[i + 1]) * s.opacity;
          after.data[i + 2] += (color.b - after.data[i + 2]) * s.opacity;
        }
      }
    } else Fill.paint(after, b, W, res, color, s.opacity);
    cx.putImageData(after, b.x, b.y);
    pushPatch('Fill', frame, layer, cell, b, before, after);
    Doc.touch(cell, frame);
    ColorPicker.addRecent(Prefs.d.color);
  },
  move(p) {
    if (!this.pts) return;
    this.pts.push({ x: p.x, y: p.y });
    this.paintLasso();
  },
  up() {
    if (!this.pts) return;
    const pts = this.pts;
    this.pts = null;
    if (pts.length > 2) {
      const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
      const r = { x: Math.min(...xs) - 2, y: Math.min(...ys) - 2, w: Math.max(...xs) - Math.min(...xs) + 4, h: Math.max(...ys) - Math.min(...ys) + 4 };
      commitCanvas(Stage.stroke, r, Tools.strokeAlpha, Tools.strokeMode, 'Lasso fill');
    }
    Tools.endStroke();
    Stage.dirty();
  },
  paintLasso() {
    const x = Stage.sx, p = Doc.p;
    x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
    x.clearRect(0, 0, p.width, p.height);
    x.fillStyle = Prefs.d.color;
    x.beginPath(); this.pts.forEach((q, i) => (i ? x.lineTo(q.x, q.y) : x.moveTo(q.x, q.y))); x.closePath(); x.fill();
    Stage.dirty();
  },
  cancel() { if (this.pts) { this.pts = null; Tools.endStroke(); Stage.dirty(); } },
});

/* ---------- text ---------- */
const FONTS = ['Arial', 'Arial Black', 'Helvetica Neue', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Segoe UI', 'Bahnschrift', 'Avenir Next', 'Futura', 'Optima',
  'Georgia', 'Times New Roman', 'Palatino Linotype', 'Palatino', 'Baskerville', 'Rockwell', 'American Typewriter', 'Courier New', 'Consolas', 'Menlo',
  'Comic Sans MS', 'Chalkboard SE', 'Marker Felt', 'Noteworthy', 'Impact', 'Segoe Print', 'Segoe Script', 'Ink Free', 'Snell Roundhand', 'Gabriola'];
/* The fonts this device has (Windows and iPad have different ones; a missing font quietly becomes the default). */
function installedFonts() {
  if (installedFonts.list) return installedFonts.list;
  const x = createCanvas(1, 1).getContext('2d'), text = 'mmmmmmmmmmlli WQ@#';
  const w = (f) => { x.font = '40px ' + f; return x.measureText(text).width; };
  const base = ['monospace', 'serif', 'sans-serif'].map((g) => [g, w(g)]);
  const list = FONTS.filter((f) => base.some(([g, bw]) => w(`"${f}", ${g}`) !== bw));
  return (installedFonts.list = list.length ? list : FONTS);
}
Tools.def({
  id: 'text', name: 'Text', icon: 'text', key: 't',
  down(p) { if (Tools.canDraw()) TextTool.open(p); },
});
const TextTool = {
  render(text, s, color) {
    const font = `${s.italic ? 'italic ' : ''}${s.bold ? 'bold ' : ''}${s.size}px "${s.font}"`;
    const m = createCanvas(1, 1).getContext('2d');
    m.font = font;
    const lines = text.split('\n'), lh = Math.round(s.size * 1.2);
    const widths = lines.map((l) => m.measureText(l || ' ').width);
    const pad = Math.ceil(s.size * 0.25 + (s.outline ? s.size * 0.12 : 0));
    const W = Math.ceil(Math.max(...widths)) + pad * 2, H = lh * lines.length + pad * 2;
    const c = createCanvas(W, H), x = c.getContext('2d');
    x.font = font; x.textBaseline = 'middle'; x.lineJoin = 'round';
    lines.forEach((l, i) => {
      const lx = s.align === 'center' ? (W - widths[i]) / 2 : s.align === 'right' ? W - pad - widths[i] : pad;
      const ly = pad + lh * i + lh / 2;
      if (s.outline) { x.strokeStyle = s.outlineColor; x.lineWidth = Math.max(2, s.size * 0.12); x.strokeText(l, lx, ly); }
      x.fillStyle = color; x.fillText(l, lx, ly);
    });
    return c;
  },
  open(p) {
    const s = Prefs.tool('text'), fonts = installedFonts();
    if (!fonts.includes(s.font)) s.font = fonts[0];
    const area = h('textarea', { class: 'inp', rows: 3, placeholder: 'Type your text', autofocus: true });
    const preview = h('div', { class: 'text-preview checker' });
    const upd = () => {
      preview.textContent = '';
      if (!area.value.trim()) { preview.append(h('span', { style: 'color:#888' }, 'Preview')); return; }
      const c = this.render(area.value, { ...s, size: Math.min(s.size, 60) }, Prefs.d.color);
      c.style.maxWidth = '100%'; c.style.maxHeight = '140px';
      preview.append(c);
    };
    area.addEventListener('input', upd);
    const set = (k) => (v) => { s[k] = v; Prefs.save(); upd(); };
    const body = h('div', { style: 'display:flex;flex-direction:column;gap:12px' },
      area,
      h('div', { class: 'row' },
        UI.select({ options: fonts.map((f) => [f, f]), value: s.font, onChange: set('font') }),
        h('input', { class: 'inp num', type: 'number', min: 6, max: 600, value: s.size, title: 'Size in pixels', oninput: (e) => set('size')(clamp(+e.target.value || 12, 6, 600)) }),
      ),
      h('div', { class: 'row' },
        UI.toggle({ label: 'Bold', value: s.bold, onChange: set('bold') }),
        UI.toggle({ label: 'Italic', value: s.italic, onChange: set('italic') }),
        UI.seg({ options: [['left', 'Left'], ['center', 'Center'], ['right', 'Right']], value: s.align, onChange: set('align') }),
      ),
      h('div', { class: 'row' },
        UI.toggle({ label: 'Outline', value: s.outline, onChange: set('outline') }),
        h('input', { type: 'color', value: s.outlineColor, title: 'Outline colour', oninput: (e) => set('outlineColor')(e.target.value) }),
        h('span', { class: 'ob-hint' }, 'Text uses the current colour'),
      ),
      preview,
    );
    upd();
    UI.modal({
      title: 'Add text', body,
      buttons: [{ label: 'Cancel' }, { label: 'Add text', primary: true, onClick: () => {
        if (!area.value.trim()) return;
        const c = this.render(area.value, s, Prefs.d.color);
        Selection.place(c, Math.round(p.x) + c.width / 2, Math.round(p.y) + c.height / 2, { label: 'Text' });
        UI.toast('Drag to move, corners to resize, the yellow dot to rotate');
      } }],
    });
  },
};

/* ---------- shapes ---------- */
const SHAPES = [['line', 'Line', 'line'], ['rect', 'Rectangle', 'rect'], ['ellipse', 'Ellipse', 'ellipse'], ['triangle', 'Triangle', 'triangle'], ['polygon', 'Polygon', 'polygon'], ['star', 'Star', 'star'], ['arrow', 'Arrow', 'arrow']];
Tools.def({
  id: 'shape', name: 'Shapes', icon: 'shapes', key: 'u',
  cursorSize() { return Prefs.tool('shape').filled ? 1 : Prefs.tool('shape').size; },
  down(p) {
    if (!Tools.canDraw()) return;
    const s = Prefs.tool('shape');
    this.a = { x: p.x, y: p.y }; this.b = this.a; this.mods = p;
    Tools.beginStroke(s.opacity, Doc.layer.alphaLock ? 'source-atop' : 'source-over');
    this.redraw();
  },
  move(p) { if (!this.a) return; this.b = { x: p.x, y: p.y }; this.mods = p; this.redraw(); },
  up(p) {
    if (!this.a) return;
    if (p.x !== this.b.x || p.y !== this.b.y) this.move(p);
    const moved = Math.hypot(this.b.x - this.a.x, this.b.y - this.a.y) > 1;
    if (moved && this.rect) commitCanvas(Stage.stroke, this.rect, Tools.strokeAlpha, Tools.strokeMode, 'Shape');
    this.a = null;
    Tools.endStroke();
    Stage.dirty();
  },
  cancel() { if (this.a) { this.a = null; Tools.endStroke(); Stage.dirty(); } },
  /* Returns a list of polylines {pts, closed}. */
  geometry() {
    const s = Prefs.tool('shape'), a = this.a, m = this.mods;
    let b = this.b;
    if (s.shape === 'line' || s.shape === 'arrow') {
      if (m.shift) {
        const ang = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 12)) * (Math.PI / 12), L = Math.hypot(b.x - a.x, b.y - a.y);
        b = { x: a.x + Math.cos(ang) * L, y: a.y + Math.sin(ang) * L };
      }
      const out = [{ pts: [a, b], closed: false }];
      if (s.shape === 'arrow') {
        const ang = Math.atan2(b.y - a.y, b.x - a.x), L = Math.max(10, Math.min(Math.hypot(b.x - a.x, b.y - a.y) * 0.3, s.size * 6 + 30));
        const w1 = { x: b.x - Math.cos(ang - 0.45) * L, y: b.y - Math.sin(ang - 0.45) * L };
        const w2 = { x: b.x - Math.cos(ang + 0.45) * L, y: b.y - Math.sin(ang + 0.45) * L };
        if (s.filled) return [{ pts: [a, b], closed: false, line: true }, { pts: [w1, b, w2], closed: true }];
        out.push({ pts: [w1, b, w2], closed: false });
      }
      return out;
    }
    let dx = b.x - a.x, dy = b.y - a.y;
    if (m.shift) { const k = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * k; dy = Math.sign(dy || 1) * k; }
    const fromCenter = s.center || m.alt;
    const x0 = fromCenter ? a.x - Math.abs(dx) : Math.min(a.x, a.x + dx), y0 = fromCenter ? a.y - Math.abs(dy) : Math.min(a.y, a.y + dy);
    const w = fromCenter ? Math.abs(dx) * 2 : Math.abs(dx), hh = fromCenter ? Math.abs(dy) * 2 : Math.abs(dy);
    const cx = x0 + w / 2, cy = y0 + hh / 2;
    let pts = [];
    if (s.shape === 'rect') pts = [{ x: x0, y: y0 }, { x: x0 + w, y: y0 }, { x: x0 + w, y: y0 + hh }, { x: x0, y: y0 + hh }];
    else if (s.shape === 'triangle') pts = [{ x: cx, y: y0 }, { x: x0 + w, y: y0 + hh }, { x: x0, y: y0 + hh }];
    else if (s.shape === 'ellipse') {
      const n = Math.max(24, Math.ceil((Math.PI * (w + hh)) / 4));
      for (let i = 0; i < n; i++) { const t = (i / n) * TAU; pts.push({ x: cx + Math.cos(t) * w / 2, y: cy + Math.sin(t) * hh / 2 }); }
    } else {
      const n = clamp(s.sides | 0, 3, 24), star = s.shape === 'star', k = star ? n * 2 : n;
      for (let i = 0; i < k; i++) {
        const t = -Math.PI / 2 + (i / k) * TAU, rr = star && i % 2 ? 0.45 : 1;
        pts.push({ x: cx + Math.cos(t) * w / 2 * rr, y: cy + Math.sin(t) * hh / 2 * rr });
      }
    }
    return [{ pts, closed: true }];
  },
  redraw() {
    const s = Prefs.tool('shape'), x = Stage.sx, p = Doc.p;
    x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
    x.clearRect(0, 0, p.width, p.height);
    const polys = this.geometry();
    let rect = null;
    const grow = (q, pad) => { rect = rectUnion(rect, { x: q.x - pad, y: q.y - pad, w: pad * 2, h: pad * 2 }); };
    for (const poly of polys) {
      if (s.filled && poly.closed) {
        x.globalAlpha = 1; x.fillStyle = Prefs.d.color;
        x.beginPath(); poly.pts.forEach((q, i) => (i ? x.lineTo(q.x, q.y) : x.moveTo(q.x, q.y))); x.closePath(); x.fill();
        poly.pts.forEach((q) => grow(q, 2));
      } else {
        const st = new Stroke(x, { type: BRUSH_TYPES[s.brush] || BRUSH_TYPES.pen, size: s.size, color: Prefs.d.color, smoothing: 0, pressure: false, sym: Prefs.d.symmetry, W: p.width, H: p.height });
        st.polyline(poly.pts, poly.closed);
        rect = rectUnion(rect, st.rect());
      }
    }
    this.rect = rect;
    Stage.dirty();
  },
});

/* ---------- colour picker (eyedropper) ---------- */
Tools.def({
  id: 'pick', name: 'Color picker', icon: 'eyedropper', key: 'i',
  down(p) { this.active = true; Tools.pickAt(p); },
  move(p) { if (this.active) Tools.pickAt(p); },
  up() {
    if (!this.active) return;
    this.active = false;
    ColorPicker.addRecent(Prefs.d.color);
    if (Prefs.tool('pick').back && Tools.prev && Tools.prev !== 'pick') Tools.set(Tools.prev);
  },
  cancel() { this.active = false; },
});

/* ---------- move the view ---------- */
Tools.def({ id: 'hand', name: 'Move view', icon: 'hand', key: 'h' });

Tools.def({
  id: 'none', name: 'No tool', icon: 'brush', key: '', hidden: true,
  down() { if (performance.now() - (this.told || 0) > 4000) { this.told = performance.now(); UI.toast('Pick a tool to draw', 1600); } },
});
