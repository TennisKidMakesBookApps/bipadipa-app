'use strict';

/* The guide is editor state. Only tracing its edge or drawing the outline writes to a cell. */
const Ruler = {
  kinds: [['line', 'Line'], ['ellipse', 'Circle / oval'], ['square', 'Square'], ['rect', 'Rectangle'],
    ['triangle', 'Triangle'], ['polygon', 'Polygon'], ['star', 'Star']],
  projectId: null, geometry: null, path: null, drag: null,
  settings() { return Prefs.tool('ruler'); },
  /* The ruler stays on the canvas after you pick another tool; the brush and eraser then follow it. */
  isOn() { return !!(Doc.p && this.settings().on); },
  isLocked() { return !!this.settings().locked; },
  assists() { return this.isOn() && (Tools.id === 'brush' || Tools.id === 'eraser'); },
  setOn(on) {
    if (!on) this.cancel();
    this.settings().on = !!on;
    Prefs.save();
    this.changed();
  },
  setLocked(locked) {
    this.cancel();
    this.settings().locked = !!locked;
    Prefs.save();
    this.changed();
  },
  dimension(value) { return clamp(value, 1, 32768); },
  degrees(value) { return ((value + 180) % 360 + 360) % 360 - 180; },

  guide() {
    const p = Doc.p;
    if (!p) return null;
    if (!this.geometry || this.projectId !== p.id) {
      const size = Math.max(1, Math.round(Math.min(p.width, p.height) * .45));
      this.projectId = p.id;
      this.geometry = { x: p.width / 2, y: p.height / 2, width: size, height: size, angle: 0 };
      this.projectWidth = p.width;
      this.projectHeight = p.height;
      this.path = null;
    } else if (this.projectWidth !== p.width || this.projectHeight !== p.height) {
      const g = this.geometry, sx = p.width / this.projectWidth, sy = p.height / this.projectHeight;
      g.x *= sx; g.y *= sy;
      g.width = this.dimension(g.width * sx);
      g.height = this.settings().kind === 'square' ? g.width : this.dimension(g.height * sy);
      this.projectWidth = p.width;
      this.projectHeight = p.height;
      this.path = null;
    }
    return this.geometry;
  },
  changed() {
    this.path = null;
    Stage.dirtyOverlay();
    Bus.emit('ruler');
  },
  restore(value) {
    const g = this.guide();
    if (!g || !value || !['x', 'y', 'width', 'height', 'angle'].every(key => Number.isFinite(value[key]))) return;
    g.x = clamp(value.x, 0, Doc.p.width);
    g.y = clamp(value.y, 0, Doc.p.height);
    g.width = this.dimension(value.width);
    g.height = this.settings().kind === 'square' ? g.width : this.dimension(value.height);
    g.angle = this.degrees(value.angle);
    this.changed();
  },
  setKind(kind) {
    if (!this.kinds.some(([id]) => id === kind)) return;
    this.cancel();
    const g = this.guide();
    this.settings().kind = kind;
    if (g && kind === 'square') g.height = g.width;
    Prefs.save();
    this.changed();
  },
  setSides(value) {
    if (value === '' || !Number.isFinite(+value)) return;
    this.cancel();
    this.settings().sides = clamp(Math.round(+value), 3, 16);
    Prefs.save();
    this.changed();
  },
  resize(axis, value) {
    if (this.isLocked()) return;
    if (!['width', 'height'].includes(axis) || value === '' || !Number.isFinite(+value) || +value <= 0) return;
    this.cancel();
    const g = this.guide();
    if (!g) return;
    g[axis] = this.dimension(+value);
    if (this.settings().kind === 'square') g.width = g.height = g[axis];
    this.changed();
  },
  setAngle(value) {
    if (this.isLocked()) return;
    if (value === '' || !Number.isFinite(+value)) return;
    this.cancel();
    const g = this.guide();
    if (!g) return;
    g.angle = this.degrees(+value);
    this.changed();
  },

  /* x and y here are offsets along the ruler's axes, independent of the canvas view. */
  point(g, x, y) {
    const r = g.angle * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    return { x: g.x + x * c - y * s, y: g.y + x * s + y * c };
  },
  outline() {
    const g = this.guide();
    if (this.path) return this.path;
    const kind = this.settings().kind;
    let vertices;
    if (kind === 'line') vertices = [[-.5, 0], [.5, 0]];
    else if (kind === 'square' || kind === 'rect') vertices = [[-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]];
    else if (kind === 'triangle') vertices = [[0, -.5], [.5, .5], [-.5, .5]];
    else {
      const ellipse = kind === 'ellipse', star = kind === 'star';
      // A circle segment's sagitta bounds the error on both axes of its scaled oval.
      const sides = clamp(this.settings().sides | 0, 3, 16);
      const count = ellipse ? 4 * Math.ceil(Math.max(48, 6 * Math.sqrt(Math.max(g.width, g.height))) / 4) : sides * (star ? 2 : 1);
      vertices = Array.from({ length: count }, (_, i) => {
        const t = i * TAU / count - Math.PI / 2, radius = star && i % 2 ? .225 : .5;
        return [Math.cos(t) * radius, Math.sin(t) * radius];
      });
      if (!ellipse) {
        // Odd-sided polygons and stars do not necessarily touch every side of their circumcircle.
        const xs = vertices.map(v => v[0]), ys = vertices.map(v => v[1]);
        const left = Math.min(...xs), top = Math.min(...ys);
        const width = Math.max(...xs) - left, height = Math.max(...ys) - top;
        vertices = vertices.map(([x, y]) => [(x - left) / width - .5, (y - top) / height - .5]);
      }
    }
    this.path = { points: vertices.map(([x, y]) => this.point(g, x * g.width, y * g.height)), closed: kind !== 'line' };
    return this.path;
  },
  handles() {
    const g = this.guide(), line = this.settings().kind === 'line';
    const w = g.width / 2, h = line ? 0 : g.height / 2, gap = 18 / Stage.zoom;
    const handle = (role, x, y, anchorX, anchorY) => ({
      role, ...this.point(g, x, y), anchor: this.point(g, anchorX, anchorY),
    });
    const handles = [
      handle('move', 0, 0, 0, 0),
      handle('width', w + gap, 0, w, 0),
      handle('rotate', 0, -h - 1.6 * gap, 0, -h),
    ];
    if (!line) handles.push(handle('height', 0, h + gap, 0, h),
      handle('corner', w + gap, h + gap, w, h));
    return handles;
  },
  nearest(p, path) {
    const points = path.points, n = points.length, segments = path.closed ? n : n - 1;
    let bestSquared = Infinity, bestT = 0;
    for (let i = 0; i < segments; i++) {
      const a = points[i], b = points[(i + 1) % n], dx = b.x - a.x, dy = b.y - a.y;
      const fraction = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      const offsetX = p.x - a.x - fraction * dx, offsetY = p.y - a.y - fraction * dy;
      const squared = offsetX * offsetX + offsetY * offsetY;
      if (squared < bestSquared) { bestSquared = squared; bestT = i + fraction; }
    }
    return { distance: Math.sqrt(bestSquared), t: bestT };
  },
  /* Distance from the ruler's centre to its outline in the direction theta (radians, canvas space). */
  reach(theta) {
    const g = this.guide(), kind = this.settings().kind;
    if (kind === 'ellipse') {
      const phi = theta - g.angle * Math.PI / 180, a = Math.max(.5, g.width / 2), b = Math.max(.5, g.height / 2);
      return 1 / Math.sqrt((Math.cos(phi) / a) ** 2 + (Math.sin(phi) / b) ** 2);
    }
    const pts = this.outline().points, n = pts.length, dx = Math.cos(theta), dy = Math.sin(theta);
    let best = 0;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const ex = b.x - a.x, ey = b.y - a.y, ax = a.x - g.x, ay = a.y - g.y;
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = (ax * ey - ay * ex) / den, u = (ax * dy - ay * dx) / den;
      if (t > 0 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.max(best, t);
    }
    return best || Math.max(g.width, g.height) / 2;
  },
  /* A guide for one stroke. Its size comes from where the stroke starts: the same shape around the same
     centre, any size. A straight-line ruler gives a parallel line through the starting point. */
  follow(start) {
    const g = this.guide(), kind = this.settings().kind;
    if (kind === 'line') {
      const r = g.angle * Math.PI / 180, ux = Math.cos(r), uy = Math.sin(r);
      const snap = (q) => { const t = (q.x - start.x) * ux + (q.y - start.y) * uy; return { ...q, x: start.x + ux * t, y: start.y + uy * t }; };
      return { first: snap(start), points: (q) => [snap(q)],
        outline: () => [-1, 1].map((k) => ({ x: start.x + ux * k * 1e5, y: start.y + uy * k * 1e5 })) };
    }
    const cx = g.x, cy = g.y;
    const theta0 = Math.atan2(start.y - cy, start.x - cx);
    const scale = Math.max(1e-3, Math.hypot(start.x - cx, start.y - cy) / this.reach(theta0));
    const at = (theta, q) => { const d = scale * this.reach(theta); return { ...q, x: cx + Math.cos(theta) * d, y: cy + Math.sin(theta) * d }; };
    let theta = theta0, pressure = start.pressure;
    return {
      // The line this stroke is locked to (the ruler's shape at this stroke's size).
      outline: () => Array.from({ length: 241 }, (_, i) => at(i * TAU / 240, {})),
      first: at(theta0, start),
      points: (q) => {
        if (Math.hypot(q.x - cx, q.y - cy) < .5) return [];
        let delta = Math.atan2(q.y - cy, q.x - cx) - theta;
        delta -= TAU * Math.round(delta / TAU);
        // Walk along the shape in small steps so fast strokes still go round corners and curves.
        const radius = scale * Math.max(g.width, g.height) / 2;
        const step = clamp(2 / Math.max(1, radius), .002, .035), count = Math.max(1, Math.ceil(Math.abs(delta) / step));
        const out = [];
        for (let k = 1; k <= count; k++) {
          const f = k / count;
          out.push(at(theta + delta * f, { ...q, pressure: lerp(pressure, q.pressure, f) }));
        }
        theta += delta; pressure = q.pressure;
        return out;
      },
    };
  },
  inside(p, points) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const a = points[i], b = points[j];
      if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  },

  down(p) {
    const g = this.guide(), radius = p.type === 'touch' ? 16 : p.type === 'pen' ? 13 : 9;
    if (!this.settings().on) this.setOn(true);
    let role = 'trace';
    // A locked ruler can't be moved: every press draws along it.
    if (!this.isLocked()) {
      const handle = this.handles().find(h => Math.hypot(h.x - p.x, h.y - p.y) * Stage.zoom <= radius);
      const path = this.outline(), near = this.nearest(p, path);
      if (handle) role = handle.role;
      else if (near.distance * Stage.zoom > radius + 3 && path.closed && this.inside(p, path.points)) role = 'move';
    }
    const drag = { role, origin: { ...g }, start: p };
    if (role === 'trace') {
      if (!Tools.canDraw()) return;
      drag.guide = this.follow(p);
      drag.last = drag.guide.first;
      this.beginInk(drag);
      Tools.lockTo(drag.guide, drag.last);
      this.stroke(drag, [drag.last, drag.last]);
    }
    this.drag = drag;
  },
  move(p) {
    const drag = this.drag;
    if (!drag) return;
    if (drag.role === 'trace') { this.trace(drag, p); return; }
    const g = this.guide(), o = drag.origin, dx = p.x - drag.start.x, dy = p.y - drag.start.y;
    // each sticky spot catches once per hold: after it lets go, it stays off until the next press
    const was = drag.snap || {}, used = (drag.snapUsed = drag.snapUsed || {});
    drag.snap = {};
    const can = (k) => !used[k];
    if (drag.role === 'move') {
      // sticky at the middle of the paper (across and up-down), so it is easy to centre
      const W = Doc.p.width, H = Doc.p.height, tol = 10 / Stage.zoom;
      let nx = clamp(o.x + dx, 0, W), ny = clamp(o.y + dy, 0, H);
      if (can('x') && Math.abs(nx - W / 2) < tol) { nx = W / 2; drag.snap.x = true; }
      if (can('y') && Math.abs(ny - H / 2) < tol) { ny = H / 2; drag.snap.y = true; }
      g.x = nx; g.y = ny;
    } else if (drag.role === 'rotate') {
      const start = Math.atan2(drag.start.y - o.y, drag.start.x - o.x);
      const end = Math.atan2(p.y - o.y, p.x - o.x);
      let angle = o.angle + (end - start) * 180 / Math.PI;
      if (p.shift) angle = Math.round(angle / 15) * 15;
      else {
        // a little stop when it is perfectly upright or sideways
        const level = Math.round(angle / 90) * 90;
        if (can('level') && Math.abs(angle - level) < 5) { angle = level; drag.snap.level = true; }
      }
      g.angle = this.degrees(angle);
    } else {
      const a = o.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
      const dxLocal = dx * c + dy * s, dyLocal = dy * c - dx * s;
      const corner = drag.role === 'corner';
      let w = this.dimension(o.width + (corner || drag.role === 'width' ? dxLocal : 0));
      let h = this.dimension(o.height + (corner || drag.role === 'height' ? dyLocal : 0));
      if (this.settings().kind === 'square') {
        const useWidth = drag.role === 'width' || (corner && Math.abs(dxLocal) >= Math.abs(dyLocal));
        w = h = useWidth ? w : h;
      } else if (this.settings().kind === 'ellipse' && can('round') && Math.abs(w - h) < 8 / Stage.zoom) {
        // a little stop at a perfect circle
        if (drag.role === 'height') h = w; else w = h;
        drag.snap.round = true;
      }
      // Keep the opposite edge, or the opposite corner, fixed during a drag.
      const centre = this.point(o, drag.role === 'height' ? 0 : (w - o.width) / 2,
        drag.role === 'width' ? 0 : (h - o.height) / 2);
      Object.assign(g, { x: clamp(centre.x, 0, Doc.p.width), y: clamp(centre.y, 0, Doc.p.height), width: w, height: h });
    }
    for (const k of ['x', 'y', 'level', 'round']) if (was[k] && !drag.snap[k]) used[k] = true;
    this.changed();
  },
  beginInk(drag) {
    const settings = Prefs.tool('brush'); // the ruler draws with whatever the pen is
    drag.frame = Doc.frame; drag.layer = Doc.layer; drag.width = settings.size;
    const ctx = Stage.sx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.setLineDash([]);
    ctx.strokeStyle = Prefs.d.color; ctx.lineWidth = drag.width; ctx.lineJoin = ctx.lineCap = 'round';
    Tools.beginStroke(settings.opacity, Doc.layer.alphaLock ? 'source-atop' : 'source-over');
  },
  stroke(drag, points, closed = false) {
    const ctx = Stage.sx, pad = drag.width / 2 + 2;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
    if (closed) ctx.closePath();
    ctx.stroke();
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const p of points) {
      left = Math.min(left, p.x); top = Math.min(top, p.y);
      right = Math.max(right, p.x); bottom = Math.max(bottom, p.y);
    }
    drag.bounds = rectUnion(drag.bounds, { x: left - pad, y: top - pad, w: right - left + 2 * pad, h: bottom - top + 2 * pad });
    Stage.dirty();
  },
  trace(drag, p) {
    const points = drag.guide.points(p);
    if (!points.length) return;
    this.stroke(drag, [drag.last, ...points]);
    drag.last = points[points.length - 1];
    Tools.lockTo(drag.guide, drag.last);
  },
  finishInk(drag, label) {
    try {
      if (drag.bounds && Doc.p && drag.frame === Doc.frame && drag.layer === Doc.layer && Tools.canDraw()) {
        commitCanvas(Stage.stroke, drag.bounds, Tools.strokeAlpha, Tools.strokeMode, label);
      }
    } finally { Tools.endStroke(); Stage.dirty(); }
  },
  stamp() {
    if (!Doc.p || this.drag || !Tools.canDraw()) return;
    Player.stop();
    const path = this.outline(), draw = {};
    this.beginInk(draw);
    this.stroke(draw, path.points, path.closed);
    this.finishInk(draw, 'Draw ruler shape');
  },
  up(p) {
    const drag = this.drag;
    if (!drag) return;
    this.move(p);
    this.drag = null;
    if (drag.role === 'trace') this.finishInk(drag, 'Trace ruler');
    Stage.dirtyOverlay();
  },
  cancel() {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    if (drag.role === 'trace') { Tools.endStroke(); Stage.dirty(); }
    else { Object.assign(this.geometry, drag.origin); this.changed(); }
  },
  overlay(ctx, editing = true) {
    if (Player.playing || !Doc.p) return;
    const path = this.outline(), first = path.points[0];
    ctx.save();
    ctx.transform(...Stage.mat());
    ctx.beginPath(); ctx.moveTo(first.x, first.y);
    for (let i = 1; i < path.points.length; i++) ctx.lineTo(path.points[i].x, path.points[i].y);
    if (path.closed) ctx.closePath();
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.lineWidth = 2.6 / Stage.zoom; ctx.strokeStyle = 'rgba(255,255,255,.84)'; ctx.stroke();
    ctx.lineWidth = 1.4 / Stage.zoom; ctx.strokeStyle = '#6346a9';
    ctx.setLineDash([5 / Stage.zoom, 4 / Stage.zoom]); ctx.stroke();
    ctx.restore();
    // While it sits on a sticky spot: a guide line shows what it lined up with.
    const sn = this.drag && this.drag.snap;
    if (sn && (sn.x || sn.y || sn.level || sn.round)) {
      const g = this.guide(), W = Doc.p.width, H = Doc.p.height, line = (x0, y0, x1, y1) => { const a = Stage.toScreen(x0, y0), b = Stage.toScreen(x1, y1); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); };
      ctx.save(); ctx.strokeStyle = '#ff4fa3'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
      if (sn.x) line(W / 2, 0, W / 2, H);
      if (sn.y) line(0, H / 2, W, H / 2);
      if (sn.level || sn.round) {
        const r = g.angle * Math.PI / 180, L = Math.max(g.width, g.height) * 0.75;
        line(g.x - Math.cos(r) * L, g.y - Math.sin(r) * L, g.x + Math.cos(r) * L, g.y + Math.sin(r) * L);
        line(g.x + Math.sin(r) * L, g.y - Math.cos(r) * L, g.x - Math.sin(r) * L, g.y + Math.cos(r) * L);
      }
      ctx.restore();
    }
    // Only an unlocked ruler, with the ruler tool picked, shows the handles that move it.
    if (!editing || this.isLocked()) return;
    ctx.save();
    ctx.lineWidth = 1.5;
    for (const h of this.handles()) {
      const p = Stage.toScreen(h.x, h.y), a = Stage.toScreen(h.anchor.x, h.anchor.y);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(p.x, p.y);
      ctx.strokeStyle = '#856ac2'; ctx.stroke();
      ctx.beginPath();
      if (h.role === 'move' || h.role === 'rotate') ctx.arc(p.x, p.y, 6, 0, TAU);
      else ctx.rect(p.x - 4.5, p.y - 4.5, 9, 9);
      ctx.fillStyle = 'white'; ctx.fill(); ctx.strokeStyle = '#6346a9'; ctx.stroke();
      if (h.role === 'move') {
        ctx.beginPath(); ctx.moveTo(p.x - 3, p.y); ctx.lineTo(p.x + 3, p.y);
        ctx.moveTo(p.x, p.y - 3); ctx.lineTo(p.x, p.y + 3); ctx.stroke();
      } else if (h.role === 'rotate') {
        ctx.beginPath(); ctx.arc(p.x, p.y, 2.8, -.35, 1.6 * Math.PI); ctx.stroke();
      }
    }
    ctx.restore();
  },
};

Bus.on('project', () => { Ruler.projectId = null; });

Tools.def({
  id: 'ruler', name: 'Ruler', icon: 'ruler', key: 'shift+r',
  down(p) { Ruler.down(p); }, move(p) { Ruler.move(p); }, up(p) { Ruler.up(p); },
  cancel() { Ruler.cancel(); }, overlay(ctx) { Ruler.overlay(ctx, true); },
});
