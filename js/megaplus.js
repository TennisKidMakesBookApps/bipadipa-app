'use strict';
/* Mega Studio, part 3 (Luke, 2026-12-09): linked colours, drawing swaps, lip-sync, the Xsheet, master controllers.
   - Linked colours: every colour used in the animation; change one and it changes on every frame and layer.
   - layer.swaps = [{ id, name, data (PNG data URL), x, y }]: a layer's library of drawings (mouths, hands, eyes...).
     Put one on any frame; lip-sync uses them. MegaPlus.cells caches them as Cells.
   - Lip-sync: mouth shapes A (M B P), B (most sounds), C (E), D (A, wide), E (O), F (U W), X (quiet) are picked for
     every frame from how loud and how bright the sound is (a guess; fix any frame by putting another swap on it).
   - Xsheet: frames down, layers across; each drawing has a number, | = held. Tap a box to go there, put a drawing
     number in it, or clear it.
   - p.settings.mega.controllers = [{ id, name, groupId, poses: [{ name, parts: { layerId: swapId }, pegs: { layerId: peg } }] }]:
     one slider for a whole character: its drawings come from the nearest pose, its moves are blended between poses. */
const MegaPlus = {
  cells: new Map(),

  /* ---------- linked colours ---------- */
  /* the colours drawn in the animation, most used first: [{ rgb: [r,g,b], hex, n }] */
  usedColours(max = 30) {
    const p = Doc.p, seen = new Set(), count = new Map();
    for (const f of p.frames) for (const l of p.layers) {
      const c = f.cells[l.id];
      if (!c || !c.canvas || seen.has(c)) continue;
      seen.add(c);
      const w = c.canvas.width, hh = c.canvas.height, step = Math.max(1, Math.floor(Math.sqrt(w * hh / 40000)));
      const d = c.canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, hh).data;
      for (let y = 0; y < hh; y += step) for (let x = 0; x < w; x += step) {
        const i = (y * w + x) * 4;
        if (d[i + 3] < 200) continue;
        const k = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
        const e = count.get(k);
        if (e) e.n++; else count.set(k, { rgb: [d[i], d[i + 1], d[i + 2]], n: 1 });
      }
    }
    return [...count.values()].sort((a, b) => b.n - a.n).slice(0, max).filter((e) => e.n > 2)
      .map((e) => ({ ...e, hex: '#' + e.rgb.map((v) => v.toString(16).padStart(2, '0')).join('') }));
  },
  colours() {
    if (!Doc.p) return;
    const p = Doc.p;
    const prog = UI.progress('Finding the colours');
    setTimeout(() => {
      if (Doc.p !== p || !Mega.on()) { prog.close(); return; }
      let list;
      try { list = this.usedColours(); } finally { prog.close(); }
      const names = (Doc.p.settings.mega && Doc.p.settings.mega.palette) || {};
      const grid = h('div', { class: 'mg-pal' });
      let layerOnly = false;
      const fill = () => grid.replaceChildren(...(list.length ? list.map((c) => {
        const inp = h('input', { type: 'color', value: c.hex, class: 'mg-color', title: 'Change this colour everywhere' });
        inp.addEventListener('change', () => { if (inp.value.toLowerCase() !== c.hex) { m.close(); this.recolour(c.rgb, inp.value, layerOnly ? Doc.layer : null); } });
        const nm = h('input', { class: 'inp mg-pname', value: names[c.hex] || '', placeholder: 'name (Skin, Shirt…)', maxlength: 20 });
        nm.addEventListener('change', () => {
          if (Doc.p !== p || !Mega.on()) return;
          const name = nm.value.trim(), s = p.settings, palette = { ...s.mega?.palette };
          if (name === (palette[c.hex] || '')) return;
          if (name) palette[c.hex] = name; else delete palette[c.hex];
          Doc.change('Name linked colour', () => { s.mega = { ...s.mega, palette }; });
        });
        return h('div', { class: 'mg-pal-row' }, h('span', { class: 'mg-pal-sw', style: { background: c.hex } }), inp, nm,
          h('button', { class: 'btn small', title: 'Draw with this colour', onclick: () => { ColorPicker.set(c.hex); UI.toast('Drawing colour: ' + (names[c.hex] || c.hex)); } }, 'Use'));
      }) : [h('p', { class: 'mg-note' }, 'Nothing is drawn yet.')]));
      fill();
      const m = UI.modal({ title: 'Linked colours', cls: 'mg-modal', body: h('div', null,
        h('p', { class: 'mg-note' }, 'Every colour in your animation. Tap the second box to change a colour: it changes on every frame at once. Give colours names so you remember them.'),
        UI.toggle({ label: 'Only on the layer you are on', value: false, onChange: (v) => { layerOnly = v; } }), grid), buttons: [{ label: 'Done', primary: true }] });
    }, 30);
  },
  /* Change one colour (and its soft edges) to another on every drawing (or one layer's). One undo step. */
  recolour(rgb, hex, layer = null) {
    const to = Color.hexToRgb(hex), p = Doc.p, map = new Map(), tol = 40;
    if (Doc.active) { Doc.compact(Doc.active); Doc.active = null; }
    let changed = 0;
    for (const f of p.frames) for (const l of layer ? [layer] : p.layers) {
      const c = f.cells[l.id];
      if (!c || !c.canvas || map.has(c)) continue;
      const vector = MegaVector.data(c);
      if (vector) {
        let any = false;
        const strokes = vector.strokes.map((stroke) => {
          const from = Color.hexToRgb(stroke.color);
          if (Math.abs(from.r - rgb[0]) + Math.abs(from.g - rgb[1]) + Math.abs(from.b - rgb[2]) > tol) return stroke;
          any = true;
          return { ...stroke, color: hex };
        });
        map.set(c, any ? MegaVector.raster({ ...vector, strokes }) : c);
        if (any) changed++;
        continue;
      }
      const w = c.canvas.width, hh = c.canvas.height, src = c.canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, hh), d = src.data;
      let any = false;
      for (let i = 0; i < d.length; i += 4) {
        if (!d[i + 3]) continue;
        // the colour itself, and its soft edges: a mix of it with whatever is around keeps the same mix
        const dist = Math.abs(d[i] - rgb[0]) + Math.abs(d[i + 1] - rgb[1]) + Math.abs(d[i + 2] - rgb[2]);
        if (dist > tol) continue;
        d[i] = clamp(Math.round(to.r + d[i] - rgb[0]), 0, 255); d[i + 1] = clamp(Math.round(to.g + d[i + 1] - rgb[1]), 0, 255); d[i + 2] = clamp(Math.round(to.b + d[i + 2] - rgb[2]), 0, 255);
        any = true;
      }
      if (!any) { map.set(c, c); continue; }
      const nc = createCanvas(w, hh); nc.getContext('2d').putImageData(src, 0, 0);
      map.set(c, new Cell(nc, c.x, c.y));
      changed++;
    }
    if (!changed) { UI.toast('That colour was not found'); return; }
    Doc.change('Change colour everywhere', () => {
      for (const f of p.frames) { for (const id in f.cells) { const n = map.get(f.cells[id]); if (n) f.cells[id] = n; } f.v++; }
    });
    Render.onionCache.clear();
    UI.toast(`Changed on ${changed} drawing${changed > 1 ? 's' : ''}. Undo puts it back.`, 3000);
  },

  /* ---------- drawing swaps ---------- */
  swapCell(sw) {
    const hit = this.cells.get(sw.id);
    if (hit) return Promise.resolve(hit);
    return new Promise((res) => {
      const img = new Image();
      img.onload = () => {
        const c = createCanvas(img.width, img.height);
        c.getContext('2d').drawImage(img, 0, 0);
        const cell = MegaVector.restore(new Cell(c, sw.x, sw.y), sw.vector);
        this.cells.set(sw.id, cell);
        res(cell);
      };
      img.onerror = () => res(null);
      img.src = sw.data;
    });
  },
  /* keep the drawing on layer l, frame i as a swap */
  makeSwap(l, cell, name) {
    const c = Doc.cloneCell(cell);
    if (!c || !trimBounds(c.canvas)) return null;
    const sw = { id: uid(), name: name || 'Drawing ' + ((l.swaps || []).length + 1), data: c.canvas.toDataURL('image/png'), x: c.x, y: c.y };
    const vector = MegaVector.data(c);
    if (vector) sw.vector = vector;
    this.cells.set(sw.id, c);
    return sw;
  },
  keepSwap(l, i, name) {
    const sw = this.makeSwap(l, Doc.p.frames[i].cells[l.id], name);
    if (!sw) { UI.toast('Nothing is drawn on this frame to keep'); return null; }
    Doc.change('Keep drawing', () => { l.swaps = [...(l.swaps || []), sw]; });
    return sw;
  },
  /* put a swap on frame i (shares the drawing with the frame before when that one shows the same swap) */
  async putSwap(l, i, sw, label = 'Put drawing') {
    const p = Doc.p, frame = p.frames[i];
    const cell = await this.swapCell(sw);
    if (!cell || Doc.p !== p || !p.layers.includes(l) || !p.frames.includes(frame)) return;
    Doc.change(label, () => { frame.cells[l.id] = Doc.cloneCell(cell); frame.v++; });
  },
  /* The Mega panel's Drawings tab: this layer's kept drawings; tap one to put it on this frame. */
  swapsBody(l) {
    const grid = h('div', { class: 'mg-swapgrid' });
    {
      grid.replaceChildren(...(l.swaps || []).map((sw) => {
        const th = h('canvas', { width: 96, height: 72, class: 'checker' });
        this.swapCell(sw).then((c) => {
          if (!c) return;
          const x = th.getContext('2d'), b = { x: c.x, y: c.y, w: c.canvas.width, h: c.canvas.height }, k = Math.min(88 / b.w, 64 / b.h, 1);
          x.drawImage(c.canvas, 48 - b.w * k / 2, 36 - b.h * k / 2, b.w * k, b.h * k);
        });
        const del = h('button', { class: 'mg-x', title: 'Remove from the list', onclick: (e) => { e.stopPropagation(); Doc.change('Remove drawing', () => { l.swaps = l.swaps.filter((s) => s !== sw); }); } }, icon('close'));
        return h('button', { class: 'mg-swap', title: 'Put "' + sw.name + '" on frame ' + (Doc.fi + 1), onclick: () => this.putSwap(l, Doc.fi, sw) }, th, h('span', null, sw.name), del);
      }), h('button', { class: 'mg-swap mg-swap-add', onclick: async () => {
        const name = await UI.prompt('Name this drawing (for lip-sync: A, B, C, D, E, F or X)', 'Drawing ' + ((l.swaps || []).length + 1), 'Keep');
        if (name == null) return;
        this.keepSwap(l, Doc.fi, name.trim());
      } }, icon('plus'), h('span', null, 'Keep this frame\'s drawing')));
    }
    return grid;
  },

  /* ---------- lip-sync ---------- */
  MOUTHS: [['X', 'Quiet (closed, resting)'], ['A', 'M, B, P (lips pressed)'], ['B', 'Most sounds (a little open, teeth)'], ['C', 'E (open)'], ['D', 'A (wide open)'], ['E', 'O (round)'], ['F', 'U, W (small round)']],
  async lipSync() {
    const p = Doc.p, l = Doc.layer;
    const clips = [];
    for (const t of p.audio.tracks) for (const c of t.clips) clips.push({ t, c });
    if (!clips.length) { UI.alert('Lip-sync', 'Add a sound first (the music button at the bottom right of the timeline: record your voice or import a sound).'); return; }
    const layers = p.layers.filter((x) => x.kind !== 'group' && !x.rig && (x.swaps || []).length);
    if (!layers.length) { UI.alert('Lip-sync', 'First draw the mouths on a layer and keep each one with Swaps (name them A, B, C, D, E, F and X: see the list in Lip-sync). Then come back here.'); return; }
    let mouth = layers.includes(l) ? l : layers[0], clip = clips[0].c;
    const pickRows = h('div', { class: 'mg-lips' });
    const choice = {};
    const fillRows = () => {
      const sw = mouth.swaps;
      for (const [k] of this.MOUTHS) { const byName = sw.find((s) => s.name.trim().toUpperCase() === k); choice[k] = byName ? byName.id : choice[k] && sw.some((s) => s.id === choice[k]) ? choice[k] : ''; }
      pickRows.replaceChildren(...this.MOUTHS.map(([k, what]) => h('label', { class: 'mg-lip-row' }, h('b', null, k), h('span', null, what),
        UI.select({ options: [['', '(not used)'], ...sw.map((s) => [s.id, s.name])], value: choice[k], onChange: (v) => { choice[k] = v; } }))));
    };
    fillRows();
    const body = h('div', null,
      h('p', { class: 'mg-note' }, 'The app listens to the sound and picks a mouth for every frame. It is a good guess, not perfect: put another drawing on any frame afterwards (Swaps) to fix it.'),
      UI.field('Mouth layer', UI.select({ options: layers.map((x) => [x.id, x.name]), value: mouth.id, onChange: (v) => { mouth = layers.find((x) => x.id === v); fillRows(); } })),
      UI.field('Sound', UI.select({ options: clips.map(({ c }) => [c.id, c.name || 'Sound']), value: clip.id, onChange: (v) => { clip = clips.find((q) => q.c.id === v).c; } })),
      pickRows);
    UI.modal({ title: 'Lip-sync', cls: 'mg-modal', body, buttons: [{ label: 'Cancel' }, { label: 'Do it', primary: true, onClick: () => { this.runLipSync(mouth, clip, { ...choice }); } }] });
  },
  async runLipSync(mouth, clip, choice) {
    const p = Doc.p, buf = await AudioEngine.decode(clip.asset);
    if (Doc.p !== p || !Mega.on() || !p.layers.includes(mouth)) return;
    if (!buf) { UI.alert('Lip-sync', 'That sound could not be read.'); return; }
    const shapes = this.listen(buf, clip, p.fps);
    const byId = new Map(mouth.swaps.map((s) => [s.id, s]));
    const fallback = (k) => choice[k] || choice.B || choice.X || choice.D || Object.values(choice).find(Boolean);
    const cells = new Map();
    for (const k of new Set(shapes.map((s) => s.k))) { const id = fallback(k), sw = id && byId.get(id); if (sw) cells.set(k, await this.swapCell(sw)); }
    if (Doc.p !== p || !Mega.on() || !p.layers.includes(mouth)) return;
    if (!cells.size) { UI.alert('Lip-sync', 'Pick a drawing for at least one mouth shape.'); return; }
    Doc.change('Lip-sync', () => {
      const starts = Doc.starts();
      let prevK = null, prevCell = null;
      for (const s of shapes) {
        // the frame showing this moment (frames are added at the end when the sound is longer)
        while (starts[starts.length - 1] <= s.unit) { p.frames.push(Doc.newFrame()); starts.push(starts[starts.length - 1] + 1); }
        const fi = Doc.frameAtUnit(s.unit, starts), f = p.frames[fi], c = cells.get(s.k);
        if (!c) continue;
        const cell = prevK === s.k && fi > 0 && p.frames[fi - 1].cells[mouth.id] === prevCell ? prevCell : Doc.cloneCell(c);
        f.cells[mouth.id] = cell; f.v++;
        prevK = s.k; prevCell = cell;
      }
    });
    UI.toast(`Lip-sync done: ${shapes.length} frames of mouths on ${mouth.name}.`, 3000);
  },
  /* One mouth shape per frame unit of the sound: [{ unit, k }]. Loudness picks open or closed; how bright the sound is
     (fast wiggles = s, t, e; slow = o, u) picks the shape. Shapes last at least 2 frames so it doesn't flicker. */
  listen(buf, clip, fps) {
    const data = buf.getChannelData(0), sr = buf.sampleRate, out = [];
    const u0 = Math.round(clip.start * fps), n = Math.max(1, Math.round(clip.dur * fps));
    const stats = [];
    for (let k = 0; k < n; k++) {
      const a = Math.floor((clip.offset + k / fps) * sr), b = Math.min(data.length, Math.floor((clip.offset + (k + 1) / fps) * sr));
      let e = 0, z = 0, low = 0, lp = 0, prev = 0;
      for (let i = a; i < b; i++) {
        const v = data[i]; e += v * v;
        if ((v >= 0) !== (prev >= 0)) z++;
        lp += (v - lp) * 0.06; low += lp * lp; prev = v;
      }
      const len = Math.max(1, b - a);
      stats.push({ rms: Math.sqrt(e / len), zcr: z / len, low: Math.sqrt(low / len) / (Math.sqrt(e / len) + 1e-6) });
    }
    const loud = stats.map((s) => s.rms).sort((a, b) => a - b), peak = loud[Math.floor(loud.length * 0.95)] || 1e-6;
    let last = null, held = 0;
    stats.forEach((s, k) => {
      const L = s.rms / peak;
      let m;
      if (L < 0.08) m = 'X';
      else if (L < 0.2) m = s.zcr > 0.12 ? 'B' : 'A';
      else if (s.zcr > 0.16) m = 'B';            // hissy: s, t, f, ch
      else if (s.low > 0.75) m = L > 0.5 ? 'E' : 'F'; // deep: o, u
      else if (s.zcr > 0.07) m = 'C';            // bright: e, i
      else m = L > 0.45 ? 'D' : 'C';            // loud and open: a
      if (last && m !== last && held < 2) m = last; // don't flicker
      held = m === last ? held + 1 : 1;
      last = m;
      out.push({ unit: u0 + k, k: m });
    });
    return out;
  },

  /* ---------- Xsheet ---------- */
  exposureData(p) {
    const cols = p.layers.filter((l) => l.kind !== 'group' && !l.rig).reverse();
    const nums = new Map(); // layer id → Map(cell → number)
    for (const l of cols) {
      const m = new Map();
      for (const f of p.frames) { const c = f.cells[l.id]; if (c && c.canvas && !m.has(c)) m.set(c, m.size + 1); }
      nums.set(l.id, m);
    }
    return { cols, nums };
  },
  exposureAt(p, nums, l, i) {
    const c = p.frames[i].cells[l.id];
    const number = nums.get(l.id).get(c);
    const held = !!number && i > 0 && p.frames[i - 1].cells[l.id] === c;
    return { number, held, label: held ? '|' : number ? String(number) : '' };
  },
  xsheet() {
    const p = Doc.p;
    if (!p || !Mega.on()) return;
    Player.stop();
    if (Doc.active && !Tools.strokeActive) { Doc.compact(Doc.active); Doc.active = null; }
    const { cols, nums } = this.exposureData(p);
    const selected = cols.includes(Doc.layer) ? Doc.layer : cols[0];
    const head = h('tr', null, h('th', null, 'Frame'), ...cols.map((l) => h('th', { title: l.name }, l.name)));
    const rows = p.frames.map((f, i) => h('tr', { class: i === Doc.fi ? 'on' : '' }, h('th', null, String(i + 1) + (f.hold > 1 ? ' ×' + f.hold : '')),
      ...cols.map((l) => {
        const { number, held, label } = this.exposureAt(p, nums, l, i);
        return h('td', { class: (number ? 'has' : '') + (held ? ' held' : ''), tabindex: i === Doc.fi && l === selected ? 0 : -1,
          'aria-label': l.name + ', frame ' + (i + 1) + (number ? ', drawing ' + number : ', blank'),
          onclick: (e) => this.xsheetCell(e.currentTarget, i, l, cols, nums, m) }, label);
      })));
    const table = h('table', { class: 'mg-xs' }, h('thead', null, head), h('tbody', null, ...rows));
    table.addEventListener('focusin', (e) => {
      const cell = e.target.closest('td');
      if (!cell) return;
      const previous = table.querySelector('td[tabindex="0"]');
      if (previous) previous.tabIndex = -1;
      cell.tabIndex = 0;
    });
    table.addEventListener('keydown', (e) => {
      const cell = e.target.closest('td');
      if (!cell) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cell.click(); return; }
      const direction = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
      if (!direction) return;
      e.preventDefault();
      const row = cell.parentElement.sectionRowIndex + direction[0], col = cell.cellIndex + direction[1];
      if (col > 0) table.tBodies[0].rows[row]?.cells[col]?.focus();
    });
    const m = UI.modal({ title: 'Exposure sheet', cls: 'mg-modal mg-xs-modal', body: h('div', null,
      h('div', { class: 'mg-exposure-tools' }, h('p', { class: 'mg-note' }, 'Each number is a drawing. A vertical line holds the drawing above. Tap a cell to edit it.'),
        h('button', { class: 'btn', disabled: !cols.length, onclick: () => this.exposureEditor(m, cols, nums, Doc.layer, Doc.fi) }, icon('grid'), 'Time a range')),
      h('div', { class: 'mg-xs-wrap' }, table)), buttons: [{ label: 'Done', primary: true }] });
    const on = table.querySelector('tr.on');
    if (on) requestAnimationFrame(() => on.scrollIntoView({ block: 'center' }));
  },
  xsheetCell(anchor, i, l, cols, numbers, modal) {
    const nums = numbers.get(l.id);
    const byNum = new Map([...nums].map(([c, n]) => [n, c]));
    const locked = l.locked || Doc.ancestors(l).some((g) => g.locked);
    UI.menu(anchor, [
      { label: 'Go to frame ' + (i + 1), icon: 'target', onClick: () => { modal.close(); Doc.go(i, Doc.p.layers.indexOf(l)); } },
      { label: 'Time a range from here', icon: 'grid', disabled: locked || !!Doc.riggedGroupOf(l), onClick: () => this.exposureEditor(modal, cols, numbers, l, i) },
      { label: 'Show drawing number…', icon: 'edit', disabled: locked || !nums.size, onClick: async () => {
        const v = await UI.prompt(`Which drawing of ${l.name} on frame ${i + 1}? (1 to ${nums.size})`, '', 'Show it');
        const c = byNum.get(Math.round(+v));
        if (!c) { if (v) UI.toast('There is no drawing ' + v); return; }
        Doc.change('Xsheet', () => {
          const F = Doc.p.frames, f = F[i];
          // next to the same drawing: share it (one drawing shown longer); else a copy
          f.cells[l.id] = (i > 0 && F[i - 1].cells[l.id] === c) || (i < F.length - 1 && F[i + 1].cells[l.id] === c) ? c : Doc.cloneCell(c);
          f.v++;
        });
        modal.close(); this.xsheet();
      } },
      { label: 'Clear', icon: 'trash', danger: true, disabled: locked, onClick: () => { Doc.deleteDrawing(i, l); modal.close(); this.xsheet(); } },
    ]);
  },

  exposureEditor(sheet, cols, numbers, selected, fi) {
    const p = Doc.p;
    if (!p || !Mega.on() || !cols.length) return;
    const last = p.frames.length, max = last + 2000;
    const field = (name, control) => h('label', { class: 'me-field' }, h('span', null, name), control);
    const rowNumber = (name, value, limit) => h('input', { class: 'inp', type: 'number', inputmode: 'numeric', name, min: 1, max: limit, step: 1, value });
    const layer = h('select', { class: 'inp', name: 'layer' }, cols.map((l) => h('option', { value: l.id }, l.name)));
    const editable = (l) => l && !l.locked && l.kind !== 'group' && !l.rig && !Doc.riggedGroupOf(l) && !Doc.ancestors(l).some((g) => g.locked);
    layer.value = (cols.includes(selected) ? selected : cols.find(editable) || cols[0]).id;
    const mode = h('select', { class: 'inp', name: 'operation' },
      h('option', { value: 'hold' }, 'Hold a drawing'), h('option', { value: 'cycle' }, 'Cycle a sequence'), h('option', { value: 'clear' }, 'Clear exposures'));
    const src = rowNumber('source', fi + 1, last), srcEnd = rowNumber('sourceEnd', Math.min(fi + 2, last), last);
    const start = rowNumber('first', fi + 1, last + 1), end = rowNumber('last', Math.min(fi + 4, last), max);
    const step = h('select', { class: 'inp', name: 'spacing' }, [1, 2, 3, 4].map((v) => h('option', { value: v }, v === 1 ? '1 row' : v + ' rows')));
    const sourceLabel = field('Drawing on frame', src), sourceEndLabel = field('Last source frame', srcEnd);
    const spacingLabel = field('Show each source row for', step);
    const sources = h('div', { class: 'me-fields' }, sourceLabel, sourceEndLabel, spacingLabel);
    const preview = h('div', { class: 'me-preview', 'aria-hidden': 'true' });
    const status = h('p', { class: 'mg-note me-status', role: 'status' });
    const apply = h('button', { class: 'primary', type: 'submit' }, 'Apply');
    const form = h('form', { class: 'mg-exposures', novalidate: true },
      h('div', { class: 'me-fields' }, field('Layer', layer), field('Operation', mode)),
      sources,
      h('div', { class: 'me-fields' }, field('Write from frame', start), field('Through frame', end)),
      status, preview, h('div', { class: 'me-actions' }, apply));
    const m = UI.modal({ title: 'Time a range', cls: 'mg-modal', body: form, buttons: [] });
    const read = () => {
      const l = p.layers.find((item) => item.id === layer.value), op = mode.value;
      if (Doc.p !== p || !Mega.on()) return { error: 'Open this sheet again in Mega Studio.' };
      if (!editable(l)) return { error: 'Choose an unlocked drawing layer outside a character rig.' };
      const first = start.valueAsNumber, through = end.valueAsNumber;
      const inRange = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;
      const firstLimit = op === 'clear' ? last : last + 1, finalLimit = op === 'clear' ? last : max;
      if (!inRange(first, 1, firstLimit)) return { error: 'Choose a starting frame from 1 to ' + firstLimit + '.' };
      if (!inRange(through, first, finalLimit)) return { error: 'Choose an ending frame from ' + first + ' to ' + finalLimit + '.' };
      let pattern = [null], stride = 1;
      if (op !== 'clear') {
        const a = src.valueAsNumber, b = op === 'cycle' ? srcEnd.valueAsNumber : a;
        if (!inRange(a, 1, last) || !inRange(b, a, last)) return { error: 'Choose source frames in order between 1 and ' + last + '.' };
        pattern = p.frames.slice(a - 1, b).map((f) => f.cells[l.id]?.canvas ? f.cells[l.id] : null);
        if (!pattern.some(Boolean)) return { error: op === 'cycle' ? 'Choose a sequence that contains a drawing.' : 'Choose a source frame with a drawing.' };
        if (op === 'cycle') stride = Number(step.value);
      }
      // Capture source exposures before replacing a destination that could overlap them.
      const at = (offset) => pattern[Math.floor(offset / stride) % pattern.length];
      return { l, op, first, through, at };
    };
    const refresh = () => {
      const op = mode.value;
      sources.hidden = op === 'clear';
      sourceEndLabel.hidden = spacingLabel.hidden = op !== 'cycle';
      sourceLabel.firstChild.textContent = op === 'cycle' ? 'First source frame' : 'Drawing on frame';
      start.max = op === 'clear' ? last : last + 1;
      end.max = op === 'clear' ? last : max;
      const plan = read();
      preview.replaceChildren();
      apply.disabled = !!plan.error;
      if (plan.error) { status.textContent = plan.error; return; }
      const { first, through, l, at } = plan, n = through - first + 1, extra = Math.max(0, through - last);
      status.textContent = n + (n === 1 ? ' row' : ' rows') + ' on ' + l.name + (extra ? ' · adds ' + extra + (extra === 1 ? ' frame' : ' frames') + ' to the scene' : '') + '.';
      const nums = numbers.get(l.id);
      for (let i = 0; i < Math.min(n, 8); i++) {
        const c = at(i), swatch = h('canvas', { width: 52, height: 40 });
        if (c) {
          const scale = Math.min(48 / c.canvas.width, 36 / c.canvas.height), w = c.canvas.width * scale, ht = c.canvas.height * scale;
          swatch.getContext('2d').drawImage(c.canvas, (52 - w) / 2, (40 - ht) / 2, w, ht);
        }
        preview.append(h('div', { class: 'me-cell', title: 'Frame ' + (first + i) + (c ? ', source drawing ' + nums.get(c) : ', blank') },
          h('small', null, String(first + i)), swatch, h('b', null, c ? '#' + nums.get(c) : 'Blank')));
      }
      if (n > 8) preview.append(h('span', { class: 'me-more' }, '+' + (n - 8)));
    };
    form.addEventListener('input', refresh);
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const plan = read();
      if (plan.error) { refresh(); return; }
      const { l, op, first, through, at } = plan;
      const edits = [];
      for (let i = first - 1; i < through; i++) {
        const cell = at(i - first + 1);
        if ((p.frames[i]?.cells[l.id] || null) !== cell) edits.push([i, cell]);
      }
      if (edits.length || through > last) Doc.change({ hold: 'Hold exposure', cycle: 'Cycle exposures', clear: 'Clear exposures' }[op], () => {
        while (p.frames.length < through) p.frames.push(Doc.newFrame());
        for (const [i, cell] of edits) {
          const frame = p.frames[i];
          if (cell) frame.cells[l.id] = cell; else delete frame.cells[l.id];
          frame.v++;
        }
      });
      m.close();
      if (sheet) { sheet.close(); this.xsheet(); }
    });
    refresh();
  },

  /* ---------- master controllers ---------- */
  ctrlList() { return (Doc.p.settings.mega && Doc.p.settings.mega.controllers) || []; },
  setCtrls(list, label) { Doc.change(label, () => { const s = Doc.p.settings; s.mega = { ...(s.mega || {}), controllers: list }; }); },
  /* The Mega panel's Move tab: master controllers (one slider for a whole character). */
  controllersBody() {
    const p = Doc.p, g = Mega.target();
    const body = h('div', { class: 'mg-col mg-ctrl' });
    const list = this.ctrlList();
    if (!list.length) body.append(h('p', { class: 'mg-note' }, 'A controller is one slider that changes a whole character: its drawings and its moves. Pose the character, save the pose, make the next pose, save it… then slide between them on any frame.'));
    for (const c of list) {
      const grp = p.layers.find((x) => x.id === c.groupId);
      if (!grp) continue;
      const n = c.poses.length;
      const out = h('span', { class: 'sv' }, n ? c.poses[0].name : '');
      const inp = h('input', { type: 'range', min: 0, max: Math.max(0, n - 1), step: 0.05, value: 0, disabled: n < 2 });
      inp.addEventListener('input', () => { out.textContent = c.poses[Math.round(+inp.value)].name; this.preview(c, +inp.value); });
      inp.addEventListener('change', () => this.applyCtrl(c, +inp.value));
      body.append(h('div', { class: 'mg-ctrl-box' }, h('b', null, c.name + ' (' + grp.name + ')'), h('label', { class: 'sl' }, inp, out),
        h('div', { class: 'mg-row' },
          h('button', { class: 'btn small', onclick: async () => { const nm = await UI.prompt('Name this pose', 'Pose ' + (n + 1), 'Save'); if (nm != null) this.savePose(c, grp, nm.trim() || 'Pose ' + (n + 1)); } }, icon('plus'), 'Save this frame as a pose'),
          h('button', { class: 'btn small danger', title: 'Remove this controller', onclick: () => this.setCtrls(this.ctrlList().filter((x) => x.id !== c.id), 'Remove controller') }, icon('trash')))));
    }
    body.append(h('button', { class: 'btn', disabled: !g, onclick: async () => {
      const grp = g && (g.kind === 'group' ? g : Doc.groupOf(g) || g);
      const nm = await UI.prompt(`New controller for "${grp.name}"`, grp.name + ' turn', 'Make it');
      if (nm == null) return;
      const c = { id: uid(), name: nm.trim() || 'Controller', groupId: grp.id, poses: [] };
      this.savePose(c, grp, 'Pose 1', true);
      UI.toast('Saved Pose 1 from this frame. Change the character, then save the next pose.', 4000);
    } }, icon('dial'), g ? `New controller for "${(g.kind === 'group' ? g : Doc.groupOf(g) || g).name}"` : 'Pick a character first'));
    return body;
  },
  /* the character as it is on this frame: each layer's drawing (kept as a swap) and its move */
  savePose(c, grp, name, create = false) {
    const p = Doc.p, f = Doc.frame, parts = {}, pegs = {}, drawings = [];
    if (!p?.layers.includes(grp)) return;
    const layers = grp.kind === 'group' ? [grp, ...p.layers.filter((x) => Doc.isUnder(x, grp))] : [grp];
    for (const l of layers) {
      if (l.peg || l.kind !== 'group') pegs[l.id] = Mega.pegAt(l, Doc.fi) || { ...Mega.PEG0 };
      if (l.kind === 'group' || l.rig) continue;
      const cell = f.cells[l.id];
      if (!cell || !cell.canvas) { parts[l.id] = null; continue; }
      const sw = this.makeSwap(l, cell, name + ' (' + l.name + ')');
      if (sw) { parts[l.id] = sw.id; drawings.push([l, sw]); }
    }
    const list = this.ctrlList(), current = create ? c : list.find((item) => item.id === c.id);
    if (!current) return;
    const next = { ...current, poses: [...current.poses, { name, parts, pegs }] };
    Doc.change(create ? 'New controller' : 'Save pose', () => {
      for (const [layer, swap] of drawings) layer.swaps = [...(layer.swaps || []), swap];
      const controllers = create ? [...list, next] : list.map((item) => item === current ? next : item);
      p.settings.mega = { ...p.settings.mega, controllers };
    });
  },
  preview(c, v) {
    const a = c.poses[Math.floor(v)], b = c.poses[Math.min(c.poses.length - 1, Math.ceil(v))], t = v - Math.floor(v);
    if (!a) return;
    Mega.previewMany = new Map();
    for (const id in a.pegs) {
      const A = a.pegs[id], B = (b && b.pegs[id]) || A, o = {};
      for (const k in Mega.PEG0) o[k] = (A[k] ?? Mega.PEG0[k]) + ((B[k] ?? Mega.PEG0[k]) - (A[k] ?? Mega.PEG0[k])) * t;
      const l = Doc.p.layers.find((x) => x.id === id);
      if (l) Mega.previewMany.set(id, { v: o, track: l.peg || Mega.newPeg(l, Doc.fi) });
    }
    Stage.dirty();
  },
  /* put the controller's value on this frame: drawings from the nearest pose, moves blended (keys on this frame) */
  async applyCtrl(c, v) {
    Mega.previewMany = null;
    const request = this.ctrlRequest = Symbol();
    const p = Doc.p, f = Doc.frame, fi = Doc.fi;
    const near = c.poses[Math.round(v)], a = c.poses[Math.floor(v)], b = c.poses[Math.min(c.poses.length - 1, Math.ceil(v))], t = v - Math.floor(v);
    if (!near) return;
    const cells = {};
    for (const id in near.parts) {
      const l = p.layers.find((x) => x.id === id), sw = l && near.parts[id] && (l.swaps || []).find((s) => s.id === near.parts[id]);
      cells[id] = sw ? await this.swapCell(sw) : null;
    }
    if (request !== this.ctrlRequest || Doc.p !== p || Doc.frame !== f || !Mega.on() || !this.ctrlList().includes(c)) {
      Stage.dirty();
      return;
    }
    Doc.change('Controller', () => {
      for (const id in cells) {
        if (!p.layers.some((layer) => layer.id === id)) continue;
        if (cells[id]) f.cells[id] = Doc.cloneCell(cells[id]); else delete f.cells[id];
      }
      f.v++;
      for (const id in a.pegs) {
        const l = p.layers.find((x) => x.id === id);
        if (!l) continue;
        const A = a.pegs[id], B = (b && b.pegs[id]) || A, o = {};
        for (const k in Mega.PEG0) o[k] = (A[k] ?? Mega.PEG0[k]) + ((B[k] ?? Mega.PEG0[k]) - (A[k] ?? Mega.PEG0[k])) * t;
        const moved = o.x || o.y || o.s !== 1 || o.r || o.b;
        if (!moved && !l.peg) continue;
        const peg = l.peg ? { ...l.peg, keys: { ...l.peg.keys } } : Mega.newPeg(l, fi);
        peg.keys[f.id] = { ...peg.keys[f.id], ...o, e: peg.keys[f.id]?.e || 'smooth' };
        l.peg = peg;
      }
    });
  },
};
