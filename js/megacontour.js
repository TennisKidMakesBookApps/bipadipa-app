'use strict';

/* Coordinates and control points are in the drawing's own pixels, before any peg or camera movement. */
const MegaContour = {
  editable(layer) {
    return layer && !layer.rig && !Doc.isGroup(layer) &&
      [layer, ...Doc.ancestors(layer)].every(part => part.visible && !part.locked);
  },

  paint(ctx, points, style) {
    if (points.length < 2) return;
    const path = new Path2D();
    path.moveTo(points[0].x, points[0].y);
    const segment = (a, b) => path.bezierCurveTo(a.x + a.out.x, a.y + a.out.y,
      b.x + b.in.x, b.y + b.in.y, b.x, b.y);
    for (let i = 1; i < points.length; i++) segment(points[i - 1], points[i]);
    if (style.closed && points.length >= 3) {
      segment(points[points.length - 1], points[0]);
      path.closePath();
      if (style.mode !== 'line') { ctx.fillStyle = style.fill; ctx.fill(path); }
    }
    if (style.mode !== 'fill') {
      ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.lineWidth = style.width;
      ctx.strokeStyle = style.line; ctx.stroke(path);
    }
  },

  raster(shape) {
    const ink = createCanvas(Doc.p.width, Doc.p.height);
    this.paint(ink.getContext('2d', { willReadFrequently: true }), shape.points, shape.style);
    return Doc.cellFromCanvas(ink);
  },

  /* The cel may be cropped on disk or expanded while painting. Compare the visible pixels in project coordinates. */
  sample(cell) {
    if (!cell || !cell.canvas) return null;
    const b = trimBounds(cell.canvas);
    if (!b) return null;
    return { box: [cell.x + b.x, cell.y + b.y, b.w, b.h],
      pixels: cell.canvas.getContext('2d').getImageData(b.x, b.y, b.w, b.h) };
  },
  matches(shape, sample) {
    if (!sample || !shape || !Array.isArray(shape.points) || !shape.style || !Array.isArray(shape.box)) return false;
    if (!shape.box.every((n, i) => n === sample.box[i])) return false;
    const original = this.sample(this.raster(shape));
    return original && original.box.every((n, i) => n === sample.box[i]) && sameImageData(original.pixels, sample.pixels);
  },
  copyPoints(points) { return points.map(p => ({ x: p.x, y: p.y, in: { ...p.in }, out: { ...p.out } })); },
  shapeOn(art, cell, frame) {
    if (!art || !art.drawings) return { shape: null, clean: false };
    const sample = this.sample(cell);
    const direct = cell && art.drawings[cell.id];
    if (direct) return { shape: direct, clean: this.matches(direct, sample) };
    if (!sample) return { shape: null, clean: !cell || !cell.canvas };
    // Regular frame copies receive a fresh cel ID. The original contour still fits if every raster pixel agrees.
    const byFrame = art.drawings[(art.frames || {})[frame.id]];
    if (byFrame && this.matches(byFrame, sample)) return { shape: byFrame, clean: true };
    const match = Object.values(art.drawings).find(shape => shape !== byFrame && this.matches(shape, sample));
    return { shape: match || byFrame || null, clean: !!match };
  },

  record(layer, frames, cel, shape) {
    const old = layer.contourArt || {}, drawings = { ...old.drawings, [cel.id]: shape };
    const frameMap = { ...old.frames };
    for (const frame of frames) frameMap[frame.id] = cel.id;
    const current = new Set(Doc.p.frames.map(f => f.id));
    for (const id of Object.keys(frameMap)) if (!current.has(id)) delete frameMap[id];
    const used = new Set(Object.values(frameMap));
    for (const frame of Doc.p.frames) {
      const c = frame.cells[layer.id];
      if (c && drawings[c.id]) used.add(c.id);
    }
    // A duplicate can still carry an earlier shape even though the normal duplicate command assigns it a new cell.
    for (const [id, drawing] of Object.entries(drawings)) if (!used.has(id)) {
      const checked = new Map();
      for (const frame of Doc.p.frames) {
        const c = frame.cells[layer.id];
        if (!c || frameMap[frame.id] || drawings[c.id]) continue;
        if (!checked.has(c)) checked.set(c, this.matches(drawing, this.sample(c)));
        if (checked.get(c)) { frameMap[frame.id] = id; used.add(id); }
      }
      if (!used.has(id)) delete drawings[id];
    }
    layer.contourArt = { version: 1, drawings, frames: frameMap };
  },

  open() {
    if (!Mega.on() || !Doc.p) return;
    if (!this.editable(Doc.layer)) { UI.toast('Select a visible, unlocked drawing layer to edit its contour.'); return; }
    if (document.querySelector('.mc-editor')) return;
    Player.stop();
    if (Selection.floating) Selection.commit();
    const project = Doc.p, frame = Doc.frame, layer = Doc.layer;
    const W = project.width, H = project.height;
    const source = Doc.shownCell(frame, layer), isShapeLayer = layer.contourArt?.version === 1;
    const original = this.shapeOn(isShapeLayer ? layer.contourArt : null, source, frame);
    const points = this.copyPoints(original.shape?.points || []);
    const newLayer = !isShapeLayer || layer.alphaLock || !original.clean;
    let selected = points.length - 1, zoom = 1, panX = 0, panY = 0, panning = false, drag = null;
    const style = original.shape ? { ...original.shape.style } : { mode: 'line', closed: false, line: Prefs.d.color, fill: '#829de4',
      width: clamp(Number(Prefs.tool('brush').size) || 4, 0.5, 512) };
    const canvas = h('canvas', { class: 'mc-canvas', tabindex: 0, 'aria-label': 'Contour canvas. Enter adds a point. Arrow keys move it. Delete removes it.' });
    const ctx = canvas.getContext('2d');
    const tile = createCanvas(16, 16), tileCtx = tile.getContext('2d');
    tileCtx.fillStyle = '#f1f3f6'; tileCtx.fillRect(0, 0, 16, 16);
    tileCtx.fillStyle = '#dce0e7'; tileCtx.fillRect(0, 0, 8, 8); tileCtx.fillRect(8, 8, 8, 8);
    const paper = ctx.createPattern(tile, 'repeat');
    const select = h('select', { class: 'inp', 'aria-label': 'Point' });
    const mode = UI.select({ options: [['line', 'Stroke'], ['fill', 'Fill'], ['both', 'Stroke and fill']], value: style.mode,
      onChange: v => { style.mode = v; if (v !== 'line') style.closed = true; update(); } });
    const closed = h('input', { type: 'checkbox', onchange: () => { style.closed = closed.checked; update(); } });
    const line = h('input', { type: 'color', value: style.line, oninput: () => { style.line = line.value; draw(); } });
    const fill = h('input', { type: 'color', value: style.fill, oninput: () => { style.fill = fill.value; draw(); } });
    const width = h('input', { class: 'inp', type: 'number', min: 0.5, max: 512, step: 0.5, value: style.width,
      onchange: () => { style.width = clamp(width.valueAsNumber || style.width, 0.5, 512); width.value = style.width; draw(); } });
    const field = (name, input) => h('label', { class: 'mc-field' }, h('span', null, name), input);
    const btn = (label, fn, title) => h('button', { class: 'btn small', title, onclick: fn }, label);
    const smooth = btn('Smooth', () => {
      const p = points[selected];
      const prev = points[selected - 1] || (style.closed ? points.at(-1) : p);
      const next = points[selected + 1] || (style.closed ? points[0] : p);
      const dx = next.x - prev.x, dy = next.y - prev.y, length = Math.hypot(dx, dy) || 1;
      const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) / 3;
      const a = dist(p, prev), b = dist(p, next);
      p.in = { x: -dx * a / length, y: -dy * a / length }; p.out = { x: dx * b / length, y: dy * b / length };
      draw();
    }, 'Give the selected point smooth curve handles');
    const corner = btn('Corner', () => { points[selected].in = { x: 0, y: 0 }; points[selected].out = { x: 0, y: 0 }; draw(); }, 'Retract both handles');
    const remove = btn('Delete point', () => {
      points.splice(selected, 1); selected = Math.min(selected, points.length - 1); update();
    });
    select.addEventListener('change', () => { selected = Number(select.value); update(); });
    const status = h('span', { class: 'mc-count', 'aria-live': 'polite' });
    const pan = btn('Pan', () => { panning = !panning; update(); }, 'Drag the view');
    const zoomOut = btn('−', () => scale(zoom / 1.5), 'Zoom out');
    const zoomIn = btn('+', () => scale(zoom * 1.5), 'Zoom in');
    const fit = btn('Fit', () => { zoom = 1; panX = 0; panY = 0; update(); }, 'Fit the drawing');
    const picker = h('div', { class: 'mc-fields' },
      field('Ink', mode), field('Stroke colour', line), field('Width (px)', width), field('Fill colour', fill),
      h('label', { class: 'mc-check' }, closed, 'Close path'), field('Point', select),
      h('div', { class: 'mc-actions' }, smooth, corner, remove));
    const info = h('div', { class: 'mc-info' }, h('b', null, layer.name), ' · Frame ' + (Doc.fi + 1),
      layer.alphaLock ? ' · Alpha locked' : '');
    const help = !isShapeLayer ? 'Save as a shape layer to edit these points later. Apply ink paints on this drawing.' :
      layer.alphaLock ? 'Alpha lock is on. Saving creates a separate shape layer.' :
      newLayer ? 'This drawing contains other pixel edits. Saving creates a separate shape layer and keeps the original artwork.' :
      'This layer keeps the editable points. Saving updates this drawing wherever its exposure is held.';
    const shapeButton = { label: newLayer ? 'Save as shape layer' : 'Save shape', primary: isShapeLayer, onClick: commitShape };
    const buttons = [{ label: 'Cancel' }, shapeButton];
    if (!isShapeLayer) buttons.push({ label: 'Apply ink', primary: true, onClick: commit });
    const modal = UI.modal({ title: 'Contour drawing', cls: 'mc-editor', dismiss: false,
      body: h('div', { class: 'mc-grid' },
        h('div', { class: 'mc-view' }, info, canvas, h('div', { class: 'mc-navigation' }, pan, zoomOut, zoomIn, fit, status)),
        h('div', { class: 'mc-inspector' }, picker,
          h('p', null, 'Tap to place a corner. Drag as you place a point to make a curve. Drag its handles to shape the line.'),
          h('p', { class: 'mc-save-help' }, help))),
      buttons,
      onClose: () => observer.disconnect() });
    const apply = modal.el.querySelector('.m-foot .primary');
    const saveShape = modal.el.querySelectorAll('.m-foot button')[1];
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);

    function metrics() {
      const bounds = canvas.getBoundingClientRect();
      const scale = Math.max(0.0001, Math.min(Math.max(1, bounds.width - 22) / W, Math.max(1, bounds.height - 22) / H) * zoom);
      return { bounds, scale, x: (bounds.width - W * scale) / 2 + panX, y: (bounds.height - H * scale) / 2 + panY };
    }
    function position(e) {
      const m = metrics();
      return { x: (e.clientX - m.bounds.left - m.x) / m.scale, y: (e.clientY - m.bounds.top - m.y) / m.scale };
    }
    function scale(value) {
      const next = clamp(value, 1, 8);
      panX *= next / zoom; panY *= next / zoom; zoom = next;
      if (zoom === 1) { panX = 0; panY = 0; }
      update();
    }
    function add(x, y) {
      points.push({ x, y, in: { x: 0, y: 0 }, out: { x: 0, y: 0 } });
      selected = points.length - 1;
    }
    function update() {
      select.replaceChildren(...(points.length ? points.map((p, i) => h('option', { value: i, selected: selected === i }, String(i + 1))) :
        [h('option', null, 'No points')]));
      select.disabled = corner.disabled = remove.disabled = selected < 0; smooth.disabled = selected < 0 || points.length < 2;
      closed.disabled = style.mode !== 'line'; closed.checked = style.closed;
      line.disabled = width.disabled = style.mode === 'fill'; fill.disabled = style.mode === 'line';
      apply.disabled = points.length < (style.mode === 'line' ? 2 : 3);
      saveShape.disabled = apply.disabled;
      zoomOut.disabled = zoom === 1; zoomIn.disabled = zoom === 8;
      pan.setAttribute('aria-pressed', String(panning)); canvas.classList.toggle('mc-pan', panning);
      status.textContent = Math.round(zoom * 100) + '%';
      draw();
    }

    function draw() {
      const m = metrics(), ratio = Math.min(window.devicePixelRatio || 1, 3);
      const w = Math.max(1, Math.round(m.bounds.width * ratio)), hh = Math.max(1, Math.round(m.bounds.height * ratio));
      if (canvas.width !== w || canvas.height !== hh) { canvas.width = w; canvas.height = hh; }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, m.bounds.width, m.bounds.height);
      ctx.save(); ctx.translate(m.x, m.y); ctx.scale(m.scale, m.scale);
      ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
      const cell = !isShapeLayer && Doc.shownCell(frame, layer);
      if (cell && cell.canvas) ctx.drawImage(cell.canvas, cell.x, cell.y);
      if (layer.alphaLock && !isShapeLayer) ctx.globalCompositeOperation = 'source-atop';
      MegaContour.paint(ctx, points, style);
      ctx.restore();
      ctx.save(); ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = paper;
      ctx.fillRect(m.x, m.y, W * m.scale, H * m.scale); ctx.restore();
      const screen = p => [m.x + p.x * m.scale, m.y + p.y * m.scale];
      const marker = (x, y, radius, color, square) => {
        ctx.beginPath(); ctx.fillStyle = color; ctx.strokeStyle = '#253046'; ctx.lineWidth = 1.25;
        if (square) ctx.rect(x - radius, y - radius, radius * 2, radius * 2);
        else ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill(); ctx.stroke();
      };
      const current = points[selected];
      if (current) for (const handle of [current.in, current.out]) {
        if (!(handle.x || handle.y)) continue;
        const [x, y] = screen(current), [hx, hy] = screen({ x: current.x + handle.x, y: current.y + handle.y });
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(hx, hy); ctx.strokeStyle = '#2677a4'; ctx.lineWidth = 1.5; ctx.stroke();
        marker(hx, hy, 4, '#9fe6ff', false);
      }
      for (let i = 0; i < points.length; i++) marker(...screen(points[i]), i === selected ? 5 : 4, i === selected ? '#ffd17c' : '#fff', true);
    }

    canvas.addEventListener('pointerdown', e => {
      if (drag || e.button !== 0) return;
      e.preventDefault(); canvas.focus({ preventScroll: true });
      const p = position(e), threshold = (e.pointerType === 'touch' ? 13 : 8) / metrics().scale;
      const distance = (x, y) => Math.hypot(p.x - x, p.y - y);
      let kind = 'new', target = -1;
      if (panning) kind = 'pan';
      else {
        const current = points[selected];
        // A very short handle must not cover the anchor itself.
        let best = threshold;
        for (let i = points.length - 1; i >= 0; i--) {
          const d = distance(points[i].x, points[i].y);
          if (d < best) { best = d; target = i; kind = 'anchor'; }
        }
        if (current) for (const key of ['in', 'out']) {
          const handle = current[key], d = distance(current.x + handle.x, current.y + handle.y);
          if ((handle.x || handle.y) && d < best) { best = d; target = selected; kind = key; }
        }
        if (kind === 'new' && (p.x < 0 || p.y < 0 || p.x > W || p.y > H)) return;
      }
      const previous = selected;
      if (kind === 'new') add(p.x, p.y);
      else if (target >= 0) selected = target;
      const anchor = points[selected];
      drag = { kind, id: e.pointerId, p, previous, sx: e.clientX, sy: e.clientY, panX, panY,
        start: anchor && { x: anchor.x, y: anchor.y, in: { ...anchor.in }, out: { ...anchor.out } } };
      canvas.setPointerCapture(e.pointerId); update();
    });
    function move(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      const anchor = points[selected], s = metrics().scale;
      if (drag.kind === 'pan') {
        const m = metrics(), maxX = Math.max(0, (W * s - m.bounds.width) / 2 + 12),
          maxY = Math.max(0, (H * s - m.bounds.height) / 2 + 12);
        panX = clamp(drag.panX + dx, -maxX, maxX); panY = clamp(drag.panY + dy, -maxY, maxY);
      } else if (drag.kind === 'new') {
        if (Math.abs(dx) + Math.abs(dy) < 4) { anchor.in = { x: 0, y: 0 }; anchor.out = { x: 0, y: 0 }; }
        else { anchor.in = { x: -dx / s, y: -dy / s }; anchor.out = { x: dx / s, y: dy / s }; }
      } else if (drag.kind === 'anchor') {
        anchor.x = clamp(drag.start.x + dx / s, 0, W); anchor.y = clamp(drag.start.y + dy / s, 0, H);
      } else {
        anchor[drag.kind] = { x: drag.start[drag.kind].x + dx / s, y: drag.start[drag.kind].y + dy / s };
      }
      draw();
    }
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', e => { if (drag && e.pointerId === drag.id) { move(e); drag = null; } });
    const cancel = e => {
      if (!drag || drag.id !== e.pointerId) return;
      if (drag.kind === 'new') points.pop();
      else if (drag.kind === 'pan') { panX = drag.panX; panY = drag.panY; }
      else points[selected] = drag.start;
      selected = drag.previous; drag = null; update();
    };
    canvas.addEventListener('pointercancel', cancel); canvas.addEventListener('lostpointercapture', cancel);
    canvas.addEventListener('keydown', e => {
      if (drag) return;
      const p = points[selected], amount = e.shiftKey ? 10 : 1;
      if (e.key === 'Enter') add(p ? clamp(p.x + W / 12, 0, W) : W / 2, p ? clamp(p.y + H / 12, 0, H) : H / 2);
      else if (p && (e.key === 'Delete' || e.key === 'Backspace')) remove.click();
      else if (p && e.key === 'ArrowRight') p.x = clamp(p.x + amount, 0, W);
      else if (p && e.key === 'ArrowLeft') p.x = clamp(p.x - amount, 0, W);
      else if (p && e.key === 'ArrowUp') p.y = clamp(p.y - amount, 0, H);
      else if (p && e.key === 'ArrowDown') p.y = clamp(p.y + amount, 0, H);
      else return;
      e.preventDefault(); e.stopPropagation(); update();
    });

    function ready() {
      if (!Mega.on() || Doc.p !== project || Doc.frame !== frame || Doc.layer !== layer || !MegaContour.editable(layer)) {
        UI.toast('The selected layer or frame changed. Reopen the contour tool.'); return false;
      }
      return !apply.disabled && !drag;
    }
    function commitShape() {
      if (!ready()) return false;
      const shape = { points: MegaContour.copyPoints(points), style: { ...style } };
      const result = MegaContour.raster(shape);
      if (!result.canvas) { UI.toast('Place the contour inside the drawing to save the shape.'); return false; }
      shape.box = [result.x, result.y, result.canvas.width, result.canvas.height];
      const old = frame.cells[layer.id];
      const now = Doc.shownCell(frame, layer);
      const clean = !newLayer && !layer.alphaLock && (original.shape ?
        MegaContour.matches(original.shape, MegaContour.sample(now)) : !Doc.hasInk(now));
      let target = layer;
      Doc.change(clean ? 'Edit contour shape' : 'Create contour shape layer', () => {
        if (!clean) {
          const names = new Set(project.layers.map(l => l.name));
          let index = 1;
          while (names.has('Shape ' + index)) index++;
          target = Doc.newLayer('Shape ' + index);
          const below = Doc.riggedGroupOf(layer) || layer;
          if (below.parent) target.parent = below.parent;
          project.layers.splice(project.layers.indexOf(below) + 1, 0, target);
          Doc.li = project.layers.indexOf(target);
        }
        const exposures = clean && old ? project.frames.filter(f => f.cells[layer.id] === old) : [frame];
        for (const f of exposures) { f.cells[target.id] = result; f.v++; }
        MegaContour.record(target, exposures, result, shape);
      });
      if (!clean && isShapeLayer) UI.toast('Saved to ' + target.name + '. The original drawing was kept.');
    }
    function commit() {
      if (!ready()) return false;
      const src = Doc.shownCell(frame, layer), old = frame.cells[layer.id];
      if (layer.alphaLock && (!src || !Doc.hasInk(src))) { UI.toast('Alpha lock needs existing ink on this drawing.'); return false; }
      const ink = createCanvas(W, H), inkCtx = ink.getContext('2d', { willReadFrequently: true });
      if (src && src.canvas) inkCtx.drawImage(src.canvas, src.x, src.y);
      let bounds, before;
      if (layer.alphaLock) {
        // The curve stays inside its control-point bounds. Limit alpha-lock comparisons to existing drawing pixels.
        let x0 = W, x1 = 0, y0 = H, y1 = 0;
        for (const p of points) {
          x0 = Math.min(x0, p.x, p.x + p.in.x, p.x + p.out.x); x1 = Math.max(x1, p.x, p.x + p.in.x, p.x + p.out.x);
          y0 = Math.min(y0, p.y, p.y + p.in.y, p.y + p.out.y); y1 = Math.max(y1, p.y, p.y + p.in.y, p.y + p.out.y);
        }
        const pad = Math.ceil(style.width / 2) + 1;
        x0 = Math.max(0, src.x, Math.floor(x0) - pad); x1 = Math.min(W, src.x + src.canvas.width, Math.ceil(x1) + pad);
        y0 = Math.max(0, src.y, Math.floor(y0) - pad); y1 = Math.min(H, src.y + src.canvas.height, Math.ceil(y1) + pad);
        if (x0 < x1 && y0 < y1) {
          bounds = [x0, y0, x1 - x0, y1 - y0];
          before = inkCtx.getImageData(...bounds).data;
        }
        inkCtx.globalCompositeOperation = 'source-atop';
      }
      MegaContour.paint(inkCtx, points, style);
      if (layer.alphaLock && (!bounds || inkCtx.getImageData(...bounds).data.every((v, i) => v === before[i]))) {
        UI.toast('Alpha lock preserves the existing ink. Move the contour over it to paint.'); return false;
      }
      const result = Doc.cellFromCanvas(ink);
      if (!result.canvas) { UI.toast('Place the contour inside the drawing to apply ink.'); return false; }
      Doc.change('Apply contour ink', () => {
        // Keep an existing exposure together. An inherited rig drawing receives a local cel.
        for (const f of project.frames) if (f === frame || (old && f.cells[layer.id] === old)) {
          f.cells[layer.id] = result; f.v++;
        }
      });
    }
    update();
  },
};
