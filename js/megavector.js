'use strict';

/* The cel keeps editable line geometry and a cropped raster of that geometry. The raster is useful to
   the ordinary paint tools, rigging, thumbnails, effects and exporters without a separate layer type. */
const MegaVector = {
  textures: [['solid', 'Solid ink'], ['graphite', 'Graphite'], ['chalk', 'Dry chalk']],
  maxNodes: 384,
  maxStrokes: 4096,
  sources: new WeakMap(),
  paths: new WeakMap(),
  tiles: new Map(),
  selection: null,
  pencil: null,
  drag: null,
  stylePreview: null,
  preview: null,

  restore(cell, data) {
    if (!cell?.canvas || data?.version !== 1 || !Array.isArray(data.strokes) || !data.strokes.length ||
        data.strokes.length > this.maxStrokes || !data.strokes.every(stroke => this.validStroke(stroke))) return cell;
    return this.attach(cell, data);
  },
  validStroke(stroke) {
    return stroke && typeof stroke.id === 'string' && /^#[\da-f]{6}$/i.test(stroke.color) &&
      Number.isFinite(stroke.width) && stroke.width > 0 && stroke.width <= 1e7 &&
      Number.isFinite(stroke.opacity) && stroke.opacity >= 0 && stroke.opacity <= 1 &&
      this.textures.some(([id]) => id === stroke.texture) && Array.isArray(stroke.points) &&
      stroke.points.length > 0 && stroke.points.length <= this.maxNodes && stroke.points.every(p => p &&
        Number.isFinite(p.x) && Math.abs(p.x) <= 1e7 && Number.isFinite(p.y) && Math.abs(p.y) <= 1e7 &&
        Number.isFinite(p.pressure) && p.pressure > 0 && p.pressure <= 1);
  },
  attach(cell, data) {
    cell.vector = data;
    this.sources.set(cell, { canvas: cell.canvas, x: cell.x, y: cell.y, version: cell.version, matches: true });
    return cell;
  },
  valid(cell) {
    if (!cell?.vector || !cell.canvas) return false;
    const source = this.sources.get(cell);
    if (!source) return false;
    if (source.version === cell.version) return source.matches;
    // The paint tools work on an expanded copy. A restored pixel edit is editable again when the ink matches.
    const box = trimBounds(cell.canvas);
    source.matches = !!box && cell.x + box.x === source.x && cell.y + box.y === source.y &&
      box.w === source.canvas.width && box.h === source.canvas.height &&
      sameImageData(cell.canvas.getContext('2d').getImageData(box.x, box.y, box.w, box.h),
        source.canvas.getContext('2d').getImageData(0, 0, box.w, box.h));
    source.version = cell.version;
    return source.matches;
  },
  copy(source, result) {
    return result?.canvas && this.valid(source) ? this.attach(result, source.vector) : result;
  },
  data(cell) { return this.valid(cell) ? cell.vector : null; },
  serialized(project) {
    const vectorCells = Object.create(null);
    for (const frame of project.frames) for (const cell of Object.values(frame.cells)) {
      if (cell?.vector && !vectorCells[cell.id] && this.valid(cell)) vectorCells[cell.id] = cell.vector;
    }
    return Object.keys(vectorCells).length ? { vectorCells } : {};
  },
  resize(cell, width, height, scale, dx, dy) {
    if (!this.valid(cell)) return undefined;
    const strokes = cell.vector.strokes.map(stroke => ({ ...stroke, width: Math.max(0.05, stroke.width * scale),
      points: stroke.points.map(point => ({ ...point, x: point.x * scale + dx, y: point.y * scale + dy })) }));
    return this.raster({ version: 1, strokes }, width, height);
  },

  /* Freehand sampling and pressure-sensitive outlines. Curve controls stay within each anchor pair
     so a sharp turn never sends its handles past the neighbouring points. */
  point(p) {
    return { x: p.x, y: p.y, pressure: 0.18 + 0.82 * Math.pow(clamp(p.pressure / 0.45, 0, 1), 0.6) };
  },
  simplify(points, width, zoom) {
    if (points.length < 3) return points.slice();
    const tolerance = Math.max(0.3, 1.2 / zoom), keep = new Set([0, points.length - 1]);
    const ranges = [[0, points.length - 1]];
    while (ranges.length) {
      const [start, end] = ranges.pop(), a = points[start], b = points[end];
      let far = tolerance, split = -1;
      for (let i = start + 1; i < end; i++) {
        const p = points[i], t = this.segmentPosition(p, a, b);
        const distance = Math.hypot(p.x - lerp(a.x, b.x, t), p.y - lerp(a.y, b.y, t),
          width * (p.pressure - lerp(a.pressure, b.pressure, t)) * 0.5);
        if (distance > far) { far = distance; split = i; }
      }
      if (split < 0) continue;
      keep.add(split);
      ranges.push([start, split], [split, end]);
    }
    const reduced = points.filter((point, i) => keep.has(i));
    if (reduced.length <= this.maxNodes) return reduced;
    return Array.from({ length: this.maxNodes }, (_, i) => reduced[Math.round(i * (reduced.length - 1) / (this.maxNodes - 1))]);
  },
  segmentPosition(point, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    return clamp(((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  },
  cubic(a, b, before, after, t) {
    const axis = (key) => {
      const min = Math.min(a[key], b[key]), max = Math.max(a[key], b[key]), u = 1 - t;
      const left = clamp(a[key] + (b[key] - before[key]) / 6, min, max);
      const right = clamp(b[key] - (after[key] - a[key]) / 6, min, max);
      return u ** 3 * a[key] + 3 * u * u * t * left + 3 * u * t * t * right + t ** 3 * b[key];
    };
    return { x: axis('x'), y: axis('y'), pressure: lerp(a.pressure, b.pressure, t) };
  },
  geometry(stroke) {
    const cached = this.paths.get(stroke);
    if (cached) return cached;
    const points = stroke.points, samples = [points[0]], maxSteps = Math.min(96, Math.floor(8192 / points.length));
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const subdivisions = clamp(Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 8), 3, maxSteps);
      for (let k = 1; k <= subdivisions; k++) samples.push(this.cubic(a, b, points[i - 2] || a, points[i + 1] || b, k / subdivisions));
    }
    const edge = new Path2D(), left = [], right = [];
    const dot = (p) => {
      const radius = stroke.width * p.pressure / 2;
      edge.moveTo(p.x + radius, p.y); edge.arc(p.x, p.y, radius, 0, TAU);
    };
    if (samples.length > 1) {
      for (let i = 0; i < samples.length; i++) {
        const p = samples[i], a = samples[i - 1] || p, b = samples[i + 1] || p;
        const dx = b.x - a.x, dy = b.y - a.y, radius = stroke.width * p.pressure / 2;
        const length = Math.hypot(dx, dy) || 1, nx = dy / length * radius, ny = -dx / length * radius;
        right.push([p.x + nx, p.y + ny]); left.push([p.x - nx, p.y - ny]);
      }
      edge.moveTo(...right[0]);
      for (const [x, y] of right) edge.lineTo(x, y);
      for (let i = left.length - 1; i >= 0; i--) edge.lineTo(...left[i]);
      edge.closePath(); dot(samples.at(-1));
    }
    dot(samples[0]);
    const result = { edge, samples };
    this.paths.set(stroke, result);
    return result;
  },
  tile(color, texture) {
    const key = color + texture;
    if (this.tiles.has(key)) return this.tiles.get(key);
    const size = 64, canvas = createCanvas(size, size), x = canvas.getContext('2d');
    const pixels = x.createImageData(size, size), { r, g, b } = Color.hexToRgb(color);
    const noise = (a, b) => {
      const n = Math.imul(a + 3, 0x1f123bb5) ^ Math.imul(b + 7, 0x9e3779b9);
      return (Math.imul(n ^ (n >>> 16), 0x45d9f3b) >>> 0) / 4294967296;
    };
    for (let y = 0; y < size; y++) for (let col = 0; col < size; col++) {
      const i = (y * size + col) * 4, grain = noise(col, y);
      const tooth = noise(col >> 1, y >> 1);
      pixels.data.set([r, g, b, texture === 'graphite' ? 78 + 177 * grain ** 1.5 : 20 + 235 * (tooth * 0.76 + grain * 0.24) ** 2.7], i);
    }
    x.putImageData(pixels, 0, 0);
    if (this.tiles.size >= 24) this.tiles.delete(this.tiles.keys().next().value);
    this.tiles.set(key, canvas);
    return canvas;
  },
  paint(ctx, strokes) {
    ctx.save();
    const alpha = ctx.globalAlpha;
    for (const stroke of strokes) {
      ctx.globalAlpha = alpha * stroke.opacity;
      ctx.fillStyle = stroke.texture === 'solid' ? stroke.color : ctx.createPattern(this.tile(stroke.color, stroke.texture), 'repeat');
      ctx.fill(this.geometry(stroke).edge);
    }
    ctx.restore();
  },
  raster(data, width = Doc.p.width, height = Doc.p.height) {
    let box = null;
    for (const stroke of data.strokes) {
      const pad = Math.ceil(stroke.width / 2) + 1;
      for (const point of stroke.points) box = rectUnion(box, { x: point.x - pad, y: point.y - pad, w: pad * 2, h: pad * 2 });
    }
    box = rectClip(box, width, height);
    if (!box) return null;
    const canvas = createCanvas(box.w, box.h), ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.translate(-box.x, -box.y);
    this.paint(ctx, data.strokes);
    const trim = trimBounds(canvas);
    if (!trim) return null;
    const cel = new Cell(trim.w === box.w && trim.h === box.h ? canvas : cropCanvas(canvas, trim.x, trim.y, trim.w, trim.h),
      box.x + trim.x, box.y + trim.y);
    return this.attach(cel, data);
  },

  /* Drawing and point editing share the same live canvas. History records the final cel only. */
  editable(layer) {
    return layer && !Doc.isGroup(layer) && !layer.rig && !layer.alphaLock && !Doc.riggedGroupOf(layer) &&
      [layer, ...Doc.ancestors(layer)].every(part => part.visible && !part.locked);
  },
  scope() {
    if (!Mega.on() || !Doc.p || !this.editable(Doc.layer)) return null;
    return { project: Doc.p, frame: Doc.frame, layer: Doc.layer, source: Doc.frame.cells[Doc.layer.id] };
  },
  isCurrent(scope, checkSource = true) {
    return scope && Mega.on() && Doc.p === scope.project && Doc.frame === scope.frame && Doc.layer === scope.layer &&
      (!checkSource || Doc.frame.cells[scope.layer.id] === scope.source);
  },
  selected(scope = this.scope()) {
    const selection = this.selection;
    if (!scope || !selection || !this.isCurrent(selection.scope, false) || !this.valid(scope.source)) return null;
    const strokes = scope.source.vector.strokes, index = strokes.findIndex(stroke => stroke.id === selection.id);
    if (index === -1) return null;
    return { scope, index, strokes, stroke: strokes[index], point: Math.min(selection.point, strokes[index].points.length - 1) };
  },
  select(scope, id, point = -1) {
    this.selection = id ? { scope, id, point } : null;
    Bus.emit('mega-vector');
    Stage.dirtyOverlay();
  },
  prefs() { return Prefs.d.megaPencil; },
  choose(id) {
    if (!Mega.on()) return;
    Player.stop();
    if (Tools.id !== id) Tools.set(id);
  },
  newLayer() {
    if (!Mega.on() || !Doc.p) return;
    Player.stop();
    const project = Doc.p, here = Doc.riggedGroupOf(Doc.layer) || Doc.layer;
    const names = new Set(project.layers.map(layer => layer.name));
    let name = 'Vector ink', index = 2;
    while (names.has(name)) name = 'Vector ink ' + index++;
    Doc.change('New vector ink layer', () => {
      const layer = Doc.newLayer(name);
      if (here.parent && Doc.ancestors(here).every(group => group.visible && !group.locked)) layer.parent = here.parent;
      Doc.li = project.layers.indexOf(here) + 1;
      project.layers.splice(Doc.li, 0, layer);
    });
    this.choose('vector-pencil');
  },
  replace(scope, strokes, label) {
    if (!this.isCurrent(scope) || !this.editable(scope.layer)) return false;
    const next = this.raster({ version: 1, strokes });
    if (strokes.length && !next) return false;
    Doc.change(label, () => {
      const frames = scope.source ? scope.project.frames.filter(frame => frame.cells[scope.layer.id] === scope.source) : [scope.frame];
      for (const frame of frames) {
        if (next) frame.cells[scope.layer.id] = next;
        else delete frame.cells[scope.layer.id];
        frame.v++;
      }
    });
    return true;
  },
  previewChanged() {
    this.preview = null;
    Stage.dirty();
  },
  live() {
    if (!Mega.on() || Player.playing) return null;
    const edit = this.pencil || this.drag || this.stylePreview;
    if (!edit || !this.isCurrent(edit.scope)) return null;
    if (this.preview) return this.preview;
    const { width, height } = edit.scope.project;
    if (!this.liveCanvas || this.liveCanvas.width !== width || this.liveCanvas.height !== height) this.liveCanvas = createCanvas(width, height);
    const ctx = this.liveCanvas.getContext('2d');
    ctx.clearRect(0, 0, width, height);
    if (this.pencil) {
      Render.drawCell(ctx, edit.scope.source);
      this.paint(ctx, [{ ...edit.stroke, points: this.simplify(edit.stroke.points, edit.stroke.width, edit.zoom) }]);
    } else this.paint(ctx, edit.strokes);
    this.preview = { layer: edit.scope.layer, canvas: this.liveCanvas };
    return this.preview;
  },
  pencilDown(p) {
    const scope = this.scope();
    if (!scope) { if (Mega.on()) UI.toast('Pick a visible, unlocked drawing layer, or add a vector ink layer.'); return; }
    if (p.x < 0 || p.y < 0 || p.x >= Doc.p.width || p.y >= Doc.p.height) return;
    const strokes = this.valid(scope.source) ? scope.source.vector.strokes : [];
    if (!strokes.length && Doc.hasInk(scope.source)) {
      UI.toast('Use New vector layer to draw over this bitmap without changing it.');
      return;
    }
    if (strokes.length >= this.maxStrokes) { UI.toast('Add another vector layer to draw more lines.'); return; }
    const style = this.prefs(), zoom = this.localZoom();
    this.pencil = { scope, strokes, zoom, stroke: { id: uid(), color: style.color, width: style.width,
      opacity: style.opacity, texture: style.texture, points: [this.point(p)] } };
    this.previewChanged();
  },
  pencilMove(p, end = false) {
    const draft = this.pencil;
    if (!draft) return;
    const points = draft.stroke.points, prev = points.at(-1);
    const next = { ...this.point(p), x: clamp(p.x, 0, draft.scope.project.width), y: clamp(p.y, 0, draft.scope.project.height) };
    if (Math.hypot(next.x - prev.x, next.y - prev.y) * draft.zoom < (end ? 0.1 : 0.65)) return;
    // Keep unusually long drags responsive without losing the most recent end of the line.
    if (points.length >= 4096) draft.stroke.points = this.simplify(points, draft.stroke.width, draft.zoom);
    draft.stroke.points.push(next);
    this.previewChanged();
  },
  pencilUp(p) {
    const draft = this.pencil;
    if (!draft) return;
    this.pencilMove(p, true);
    this.pencil = null;
    this.previewChanged();
    const stroke = { ...draft.stroke, points: this.simplify(draft.stroke.points, draft.stroke.width, draft.zoom) };
    if (this.replace(draft.scope, [...draft.strokes, stroke], 'Vector pencil')) {
      this.select(draft.scope, stroke.id);
      ColorPicker.addRecent(stroke.color);
    }
  },
  localZoom() {
    const matrix = Mega.matrix(Doc.layer, Doc.fi, Mega.stageCam());
    return Math.max(0.001, Stage.zoom * (matrix ? Math.hypot(matrix.a, matrix.b) : 1));
  },
  screen(point) {
    const world = Mega.fromLayer(point.x, point.y);
    return Stage.toScreen(world.x, world.y);
  },
  hitStroke(strokes, point, radius) {
    for (let i = strokes.length - 1; i >= 0; i--) {
      const stroke = strokes[i], { samples } = this.geometry(stroke);
      for (let k = 0; k < samples.length; k++) {
        const a = samples[k], b = samples[k + 1] || a, t = this.segmentPosition(point, a, b);
        const distance = Math.hypot(point.x - lerp(a.x, b.x, t), point.y - lerp(a.y, b.y, t));
        if (distance <= radius + stroke.width * lerp(a.pressure, b.pressure, t) / 2) return i;
      }
    }
    return -1;
  },
  editDown(p) {
    const scope = this.scope();
    if (!scope || !this.valid(scope.source)) return;
    const selected = this.selected(scope), strokes = scope.source.vector.strokes;
    let point = -1, index = -1, best = p.type === 'touch' ? 17 : 11;
    if (selected) for (let i = 0; i < selected.stroke.points.length; i++) {
      const pos = this.screen(selected.stroke.points[i]), distance = Math.hypot(p.sx - pos.x, p.sy - pos.y);
      if (distance < best) { best = distance; point = i; index = selected.index; }
    }
    if (index < 0) index = this.hitStroke(strokes, p, (p.type === 'touch' ? 14 : 8) / this.localZoom());
    if (index < 0) { this.select(scope, null); return; }
    this.select(scope, strokes[index].id, point);
    this.drag = { scope, original: strokes, strokes, index, point, start: p, moved: false };
  },
  editMove(p) {
    const drag = this.drag;
    if (!drag) return;
    const moved = Math.hypot(p.sx - drag.start.sx, p.sy - drag.start.sy) >= 2;
    if (!moved && !drag.moved) return;
    const x = moved ? p.x - drag.start.x : 0, y = moved ? p.y - drag.start.y : 0;
    const source = drag.original[drag.index];
    const points = source.points.map((point, i) => drag.point === -1 || drag.point === i ?
      { ...point, x: clamp(point.x + x, -Doc.p.width, Doc.p.width * 2), y: clamp(point.y + y, -Doc.p.height, Doc.p.height * 2) } : point);
    drag.moved = moved;
    drag.strokes = drag.original.map((stroke, i) => i === drag.index ? { ...source, points } : stroke);
    this.previewChanged();
  },
  editUp(p) {
    const drag = this.drag;
    if (!drag) return;
    this.editMove(p);
    this.drag = null;
    this.previewChanged();
    if (!drag.moved) return;
    if (!this.replace(drag.scope, drag.strokes, drag.point < 0 ? 'Move vector line' : 'Move vector point')) {
      UI.toast('Keep part of the line inside the drawing.');
    }
  },
  overlay(ctx) {
    if (!Mega.on() || Player.playing) return;
    const selected = this.selected();
    if (!selected) return;
    const stroke = (this.drag || this.stylePreview)?.strokes[selected.index] || selected.stroke;
    const { samples } = this.geometry(stroke), step = Math.max(1, Math.ceil(samples.length / 250));
    ctx.save();
    ctx.lineWidth = 2; ctx.strokeStyle = '#2e95e9'; ctx.beginPath();
    for (let i = 0; i < samples.length; i += step) {
      const p = this.screen(samples[i]);
      if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y);
    }
    const end = this.screen(samples.at(-1));
    ctx.lineTo(end.x, end.y); ctx.stroke();
    stroke.points.forEach((point, index) => {
      const p = this.screen(point), size = index === selected.point ? 6 : 4;
      ctx.beginPath(); ctx.rect(p.x - size, p.y - size, size * 2, size * 2);
      ctx.fillStyle = index === selected.point ? '#ffd57f' : '#f5fbff';
      ctx.strokeStyle = '#1f547d'; ctx.lineWidth = 1.5; ctx.fill(); ctx.stroke();
    });
    ctx.restore();
  },
  cancel() {
    if (!this.pencil && !this.drag && !this.stylePreview) return;
    this.pencil = this.drag = this.stylePreview = null;
    this.previewChanged();
  },

  adjust(selection, key, value, preview = false) {
    if (!this.isCurrent(selection.scope) || selection.stroke[key] === value) {
      if (this.stylePreview) { this.stylePreview = null; this.previewChanged(); }
      return;
    }
    const strokes = selection.strokes.map((stroke, i) => i === selection.index ? { ...stroke, [key]: value } : stroke);
    if (preview) {
      this.stylePreview = { scope: selection.scope, strokes };
      this.previewChanged();
    } else {
      this.stylePreview = null;
      this.previewChanged();
      if (this.replace(selection.scope, strokes, 'Style vector line')) this.select(selection.scope, selection.stroke.id, selection.point);
    }
  },
  editPoint(selection, add) {
    if (!this.isCurrent(selection.scope)) return;
    const { stroke, index, point, strokes, scope } = selection;
    const points = stroke.points.slice();
    let active = point;
    if (add) {
      if (points.length < 2 || points.length >= this.maxNodes) return;
      const i = clamp(point, 0, points.length - 2), a = points[i], b = points[i + 1];
      points.splice(i + 1, 0, this.cubic(a, b, points[i - 1] || a, points[i + 2] || b, 0.5));
      active = i + 1;
    } else {
      if (point < 0 || points.length < 2) return;
      points.splice(point, 1);
      active = Math.min(point, points.length - 1);
    }
    if (this.replace(scope, strokes.map((line, i) => i === index ? { ...line, points } : line), add ? 'Add vector point' : 'Remove vector point')) {
      this.select(scope, stroke.id, active);
    }
  },
  styleControls(selection) {
    const style = selection?.stroke || this.prefs();
    const change = (key, value, preview) => {
      if (selection) this.adjust(selection, key, value, preview);
      else { style[key] = value; Prefs.save(); if (key === 'width') Stage.dirtyOverlay(); }
    };
    const range = (key, label, min, max, step, fmt) => {
      const slider = UI.slider({ label, min, max, step, value: style[key], fmt, onInput: value => change(key, value, true) });
      if (selection) {
        const input = slider.querySelector('input');
        let cancelled = false;
        input.addEventListener('pointerdown', () => { cancelled = false; });
        input.addEventListener('keydown', () => { cancelled = false; });
        input.addEventListener('change', () => { if (!cancelled) change(key, input.valueAsNumber, false); });
        input.addEventListener('pointercancel', () => {
          cancelled = true; slider.set(style[key]); this.stylePreview = null; this.previewChanged();
        });
      }
      return slider;
    };
    const texture = UI.select({ options: this.textures, value: style.texture, onChange: value => change('texture', value, false) });
    texture.setAttribute('aria-label', 'Pencil texture');
    return h('div', { class: 'mv-style' },
      h('label', { class: 'mv-field' }, 'Colour', h('input', { type: 'color', value: style.color,
        onchange: e => change('color', e.target.value, false) })),
      h('label', { class: 'mv-field' }, 'Texture', texture),
      range('width', 'Width', Math.min(0.5, style.width), Math.max(128, Math.ceil(style.width)), 0.5, value => Math.round(value * 100) / 100 + ' px'),
      range('opacity', 'Opacity', 0.05, 1, 0.01, value => Math.round(value * 100) + '%'));
  },
  controls() {
    const scope = this.scope(), selection = this.selected(scope), editing = Tools.id === 'vector-points';
    const tools = UI.seg({ cls: 'mv-tools labels', value: Tools.id,
      options: [['vector-pencil', 'Pencil', 'pencil'], ['vector-points', 'Edit points', 'curve']], onChange: id => this.choose(id) });
    const button = (label, disabled, onclick, danger = false) => h('button', { class: 'btn small' + (danger ? ' danger' : ''), disabled, onclick }, label);
    const note = message => h('p', { class: 'mv-help' }, message);
    const usable = scope && (this.valid(scope.source) || !Doc.hasInk(scope.source));
    let details = null;
    if (!usable) details = note('Add a vector layer when the current drawing contains bitmap ink, or when this layer can’t be edited.');
    else if (!editing) details = this.styleControls(null);
    else if (!selection) details = note(this.valid(scope.source) ? 'Tap a line to select it. Drag a square to reshape it or drag the line to move it.' : 'Draw a line with the vector pencil first.');
    else details = h('div', { class: 'mv-edit' }, this.styleControls(selection),
      h('div', { class: 'mv-actions' },
        button('Add point', selection.stroke.points.length < 2 || selection.stroke.points.length >= this.maxNodes,
          () => this.editPoint(selection, true)),
        button('Remove point', selection.point < 0 || selection.stroke.points.length < 2,
          () => this.editPoint(selection, false)),
        button('Delete line', false, () => {
          if (this.replace(scope, selection.strokes.filter((stroke, i) => i !== selection.index), 'Delete vector line')) this.select(scope, null);
        }, true)));
    return h('div', { class: 'mv-controls' }, tools, button('New vector layer', false, () => this.newLayer()), details);
  },
};

Prefs.d.megaPencil = { width: 12, opacity: 1, texture: 'solid', color: Prefs.d.color };

Tools.def({
  id: 'vector-pencil', name: 'Vector pencil', icon: 'pencil', key: '', mega: true, hidden: true,
  down(p) { MegaVector.pencilDown(p); }, move(p) { MegaVector.pencilMove(p); }, up(p) { MegaVector.pencilUp(p); },
  cancel() { MegaVector.cancel(); }, cursorSize() { return MegaVector.prefs().width; },
});
Tools.def({
  id: 'vector-points', name: 'Edit vector points', icon: 'curve', key: '', mega: true, hidden: true, touchEdits: true,
  down(p) { MegaVector.editDown(p); }, move(p) { MegaVector.editMove(p); }, up(p) { MegaVector.editUp(p); },
  cancel() { MegaVector.cancel(); }, overlay(ctx) { MegaVector.overlay(ctx); },
});
