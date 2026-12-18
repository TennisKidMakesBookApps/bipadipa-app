'use strict';
/* The drawing area: view transform (zoom / pan / rotate / mirror), rendering, pointer + touch input. */
const Keys = { space: false };

const Stage = {
  el: null, view: null, vx: null, over: null, ox: null, dpr: 1, w: 0, h: 0, rect: null,
  zoom: 1, panX: 0, panY: 0, rot: 0, flip: false,
  comp: null, cx: null, live: null, lx: null, stroke: null, sx: null,
  needMain: false, needOver: false, raf: 0, hover: null,
  pointers: new Map(), mode: null, toolPointer: null, panStart: null, gesture: null, pendingTouch: null, checker: null,
  /* Palm rejection, once a pen is used (Prefs.d.stylusOnly): the hand resting on the screen while drawing must not move
     or zoom the drawing, or undo with a "two-finger tap". A touch is the hand when it starts while the pen is down or
     within PALM_MS of the pen being used, or when it is as wide as a palm (where the device tells the touch size).
     If the hand lands just before the pen, whatever it moved is put back when the pen lands. */
  PALM_MS: 700, PALM_SIZE: 90, penSeen: -1e9, palms: new Set(), viewBefore: null,

  init() {
    this.el = $('#stage'); this.view = $('#view'); this.over = $('#overlay');
    this.vx = this.view.getContext('2d');
    this.ox = this.over.getContext('2d');
    new ResizeObserver(() => this.resize()).observe(this.el);
    const o = this.over;
    o.addEventListener('pointerdown', (e) => this.onDown(e));
    o.addEventListener('pointermove', (e) => this.onMove(e));
    o.addEventListener('pointerup', (e) => this.onUp(e, false));
    o.addEventListener('pointercancel', (e) => this.onUp(e, true));
    o.addEventListener('lostpointercapture', (e) => this.onUp(e, true));
    o.addEventListener('pointerleave', () => { if (!this.mode) { this.hover = null; this.dirtyOverlay(); } });
    o.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    o.addEventListener('contextmenu', (e) => e.preventDefault());
    // iPad Safari: pencil and finger input on the drawing is ours. Without this it can scroll, zoom the
    // page, start text selection or the magnifier, and cut a stroke short.
    for (const t of ['touchstart', 'touchmove']) o.addEventListener(t, (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
    for (const t of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(t, (e) => e.preventDefault());
    // Safari (not the app shell) ignores user-scalable=no: two fingers anywhere would zoom the whole page instead.
    document.addEventListener('touchmove', (e) => { if (e.touches.length > 1 && e.cancelable) e.preventDefault(); }, { passive: false });
    // checkerboard for transparent backgrounds
    const ck = createCanvas(16, 16), cx = ck.getContext('2d');
    cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, 16, 16);
    cx.fillStyle = '#d9d9d9'; cx.fillRect(0, 0, 8, 8); cx.fillRect(8, 8, 8, 8);
    this.checkerTile = ck;
  },
  resize() {
    const r = this.el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const first = !this.w;
    // If the whole drawing was on screen (say, before the Layers panel opened), keep it that way.
    const keepWhole = !first && !this.autoFit && this.wholeVisible();
    this.w = r.width; this.h = r.height; this.dpr = window.devicePixelRatio || 1;
    for (const c of [this.view, this.over]) {
      c.width = Math.round(r.width * this.dpr); c.height = Math.round(r.height * this.dpr);
      c.style.width = r.width + 'px'; c.style.height = r.height + 'px';
    }
    if ((first || this.needFit || this.autoFit) && Doc.p) this.fit();
    else if (keepWhole && !this.wholeVisible()) {
      this.zoom = Math.min(this.zoom, this.fitZoom());
      this.panX = 0; this.panY = 0;
      Bus.emit('view');
    }
    // A new canvas size wipes it: draw again now, before the screen shows it, or it flickers while the timeline's
    // edge is dragged (Luke)
    if (Doc.p && Doc.p.frames) {
      if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
      this.needMain = this.needOver = true;
      try { this.renderMain(); this.renderOverlay(); } catch (e) { console.warn(e); this.dirty(); }
    } else this.dirty();
  },
  setupDoc() {
    const p = Doc.p;
    for (const c of [this.comp, this.live, this.stroke]) freeCanvas(c); // the last animation's
    for (const { canvas } of Render.onionCache.values()) freeCanvas(canvas);
    const mk = () => { const c = createCanvas(p.width, p.height); return [c, c.getContext('2d')]; };
    [this.comp, this.cx] = mk();
    [this.live, this.lx] = mk();
    this.lives = []; // more live canvases, for a lasso over a closed group (one per layer it lifted)
    [this.stroke, this.sx] = mk();
    this.checker = null;
    Joins.reset(); // line ends belong to the old drawing (or its old size)
    Render.onionCache.clear();
    this.needFit = true;
    this.fit();
  },

  /* ---------- view transform ---------- */
  toScreen(x, y) {
    const p = Doc.p, z = this.zoom, fx = this.flip ? -1 : 1, r = this.rot * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    const dx = (x - p.width / 2) * z * fx, dy = (y - p.height / 2) * z;
    return { x: this.w / 2 + this.panX + dx * c - dy * s, y: this.h / 2 + this.panY + dx * s + dy * c };
  },
  toDoc(sx, sy) {
    const p = Doc.p, z = this.zoom, fx = this.flip ? -1 : 1, r = -this.rot * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    const ox = sx - this.w / 2 - this.panX, oy = sy - this.h / 2 - this.panY;
    return { x: (ox * c - oy * s) / (z * fx) + p.width / 2, y: (ox * s + oy * c) / z + p.height / 2 };
  },
  mat() {
    const p = Doc.p, z = this.zoom, fx = this.flip ? -1 : 1, r = this.rot * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    const a = c * z * fx, b = s * z * fx, cc = -s * z, d = c * z;
    return [a, b, cc, d, this.w / 2 + this.panX - (a * p.width + cc * p.height) / 2, this.h / 2 + this.panY - (b * p.width + d * p.height) / 2];
  },
  /* The biggest zoom that shows the whole drawing (turned by rot degrees) with a small margin. */
  fitZoom(rot = this.rot) {
    const p = Doc.p, r = rot * Math.PI / 180, c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r));
    const bw = p.width * c + p.height * s, bh = p.width * s + p.height * c;
    // wide screens: edge to edge, as big as the drawing area allows (Luke, 2026-12-06, like FlipaClip; the tool bars
    // float over its edges and can be dragged away). Phones keep a small margin.
    // Mega Studio: the drawing fits between the tool columns, with room above for the camera's turn knob
    const wide = innerWidth > 600, mega = wide && Mega.on();
    const padX = mega ? 70 : wide ? 0 : 24, padY = mega ? 30 : wide ? 0 : 24;
    return clamp(Math.min((this.w - 2 * padX) / bw, (this.h - 2 * padY) / bh), 0.05, 40);
  },
  /* Is every corner of the drawing inside the drawing area? */
  wholeVisible() {
    const p = Doc.p;
    if (!p || !this.w) return false;
    return [[0, 0], [p.width, 0], [0, p.height], [p.width, p.height]].every(([x, y]) => {
      const s = this.toScreen(x, y);
      return s.x >= -1 && s.y >= -1 && s.x <= this.w + 1 && s.y <= this.h + 1;
    });
  },
  /* Zoom so the whole drawing fills the drawing area (Fit button, 0 key). Keeps fitting as panels open and close. */
  fit() {
    const p = Doc.p;
    if (!p || !this.w) return;
    this.needFit = false;
    this.autoFit = true;
    this.rot = 0;
    this.zoom = this.fitZoom(0);
    this.panX = 0; this.panY = 0;
    this.dirty(); Bus.emit('view');
  },
  actualSize() { this.zoomAt(this.w / 2, this.h / 2, 1 / this.zoom); },
  zoomAt(sx, sy, f) {
    this.autoFit = false;
    const d = this.toDoc(sx, sy);
    this.zoom = clamp(this.zoom * f, 0.05, 40);
    const s = this.toScreen(d.x, d.y);
    this.panX += sx - s.x; this.panY += sy - s.y;
    this.dirty(); Bus.emit('view');
  },
  rotateBy(deg) {
    this.autoFit = false;
    const c = this.toDoc(this.w / 2, this.h / 2);
    this.rot = (this.rot + deg) % 360;
    const s = this.toScreen(c.x, c.y);
    this.panX += this.w / 2 - s.x; this.panY += this.h / 2 - s.y;
    this.dirty(); Bus.emit('view');
  },
  toggleFlip() { this.flip = !this.flip; this.dirty(); Bus.emit('view'); UI.toast(this.flip ? 'View mirrored' : 'View normal', 900); },

  /* ---------- rendering ---------- */
  dirty() { this.needMain = this.needOver = true; this.schedule(); },
  dirtyOverlay() { this.needOver = true; this.schedule(); },
  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (!Doc.p) return;
      if (this.needMain) this.renderMain();
      if (this.needOver) this.renderOverlay();
    });
  },
  buildLive() {
    if (Mega.on()) {
      const vector = MegaVector.live();
      if (vector) return vector;
    }
    const f = Selection.floating;
    if (!Tools.strokeActive && !f) return null;
    if (f && f.parts.length > 1) { // a closed group: each of its layers shows its own part of the selection
      const map = new Map(), p = Doc.p;
      f.parts.forEach((pt, k) => {
        if (!this.lives[k]) this.lives[k] = createCanvas(p.width, p.height);
        const c = this.lives[k], x = c.getContext('2d');
        x.setTransform(1, 0, 0, 1, 0, 0);
        x.clearRect(0, 0, p.width, p.height);
        Render.drawCell(x, Doc.shownCell(Doc.frame, pt.layer));
        Selection.drawLive(x, f, pt);
        map.set(pt.layer, c);
      });
      return { map };
    }
    const p = Doc.p, layer = f ? f.layer : Doc.layer, x = this.lx;
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
    x.clearRect(0, 0, p.width, p.height);
    Render.drawCell(x, Doc.shownCell(Doc.frame, layer));
    if (Tools.strokeActive) {
      x.globalAlpha = Tools.strokeAlpha;
      x.globalCompositeOperation = Tools.strokeMode;
      x.drawImage(this.stroke, 0, 0);
      x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
    }
    if (f) Selection.drawLive(x, f);
    return { layer, canvas: this.live };
  },
  renderMain() {
    this.needMain = false;
    const p = Doc.p, c = this.cx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
    c.clearRect(0, 0, p.width, p.height);
    const cam = Mega.stageCam(); // Mega Studio: playing (or "look through the camera") shows what the camera sees
    Render.drawBg(c, false, cam);
    Reference.drawTrace(c, false); // a reference photo to trace (stage only, never exported)
    const o = p.settings.onion, onion = o.on && !Player.playing;
    if (onion && !o.above) Render.drawOnion(c);
    Rig.onStage = true; // a character being set up shows its rest pose here (never in exports)
    let live;
    try {
      live = this.buildLive();
      Render.drawLayers(c, Doc.frame, live, null, { cam, fade: !!Prefs.d.lightTable && Mega.on() && !Player.playing });
    } finally { Rig.onStage = false; }
    Reference.drawTrace(c, true);
    if (onion && o.above) Render.drawOnion(c);

    const v = this.vx, d = this.dpr, m = this.mat();
    v.setTransform(1, 0, 0, 1, 0, 0);
    v.clearRect(0, 0, this.view.width, this.view.height);
    v.setTransform(d * m[0], d * m[1], d * m[2], d * m[3], d * m[4], d * m[5]);
    v.save();
    v.shadowColor = 'rgba(0,0,0,.35)'; v.shadowBlur = 22 * d; v.shadowOffsetY = 4 * d;
    if (p.bg.transparent) {
      if (!this.checker) this.checker = v.createPattern(this.checkerTile, 'repeat');
      const k = Math.max(1, Math.round(Math.min(p.width, p.height) / 400));
      this.checker.setTransform(new DOMMatrix([k, 0, 0, k, 0, 0]));
      v.fillStyle = this.checker;
    } else v.fillStyle = '#fff';
    v.fillRect(0, 0, p.width, p.height);
    v.restore();
    v.imageSmoothingEnabled = this.zoom < 2;
    v.imageSmoothingQuality = 'high';
    v.drawImage(this.comp, 0, 0);
    if (Mega.on()) MegaPanel.renderCamera(live);
  },
  renderOverlay() {
    this.needOver = false;
    const o = this.ox, d = this.dpr, p = Doc.p;
    o.setTransform(1, 0, 0, 1, 0, 0);
    o.clearRect(0, 0, this.over.width, this.over.height);
    const g = p.settings.grid, sym = Prefs.d.symmetry, safe = g.safe ? Modes.safeRect(p) : null;
    if (g.on || g.thirds || g.center || safe || sym !== 'off') {
      const m = this.mat();
      o.setTransform(d * m[0], d * m[1], d * m[2], d * m[3], d * m[4], d * m[5]);
      o.lineWidth = 1 / this.zoom;
      const lines = (color, list, dash) => {
        o.strokeStyle = color; o.setLineDash(dash ? [6 / this.zoom, 5 / this.zoom] : []);
        o.beginPath();
        for (const [x1, y1, x2, y2] of list) { o.moveTo(x1, y1); o.lineTo(x2, y2); }
        o.stroke();
      };
      if (g.on && g.size >= 4) {
        const L = [];
        for (let x = g.size; x < p.width; x += g.size) L.push([x, 0, x, p.height]);
        for (let y = g.size; y < p.height; y += g.size) L.push([0, y, p.width, y]);
        lines('rgba(70,130,255,.35)', L);
      }
      if (g.thirds) lines('rgba(255,170,0,.7)', [[p.width / 3, 0, p.width / 3, p.height], [p.width * 2 / 3, 0, p.width * 2 / 3, p.height], [0, p.height / 3, p.width, p.height / 3], [0, p.height * 2 / 3, p.width, p.height * 2 / 3]]);
      if (g.center) lines('rgba(255,90,160,.75)', [[p.width / 2, 0, p.width / 2, p.height], [0, p.height / 2, p.width, p.height / 2]]);
      if (safe) {
        // dim what the app's buttons and captions cover, and outline the safe box
        o.fillStyle = 'rgba(20, 28, 50, .07)';
        o.beginPath();
        o.rect(0, 0, p.width, p.height);
        o.rect(safe.x, safe.y, safe.w, safe.h);
        o.fill('evenodd');
        o.lineWidth = 1.5 / this.zoom;
        lines('rgba(230, 160, 0, .9)', [[safe.x, safe.y, safe.x + safe.w, safe.y], [safe.x + safe.w, safe.y, safe.x + safe.w, safe.y + safe.h], [safe.x + safe.w, safe.y + safe.h, safe.x, safe.y + safe.h], [safe.x, safe.y + safe.h, safe.x, safe.y]], true);
        o.lineWidth = 1 / this.zoom;
      }
      if (sym !== 'off') {
        const L = [];
        if (sym === 'v' || sym === 'both') L.push([p.width / 2, 0, p.width / 2, p.height]);
        if (sym === 'h' || sym === 'both') L.push([0, p.height / 2, p.width, p.height / 2]);
        lines('rgba(180,90,255,.9)', L, true);
      }
      o.setLineDash([]);
    }
    o.setTransform(d, 0, 0, d, 0, 0);
    // Mega Studio: where the camera is (a thin frame), when it has keys
    if (Mega.on() && Tools.id !== 'camera' && !Player.playing && !Prefs.d.camView) {
      const cv = Mega.camAt(Doc.fi);
      if (cv) {
        const s = Mega.camCorners(cv).map((q) => this.toScreen(q.x, q.y));
        o.save(); o.lineWidth = 1.5; o.setLineDash([8, 6]); o.strokeStyle = 'rgba(125,211,252,.9)';
        o.beginPath(); s.forEach((q, i) => (i ? o.lineTo(q.x, q.y) : o.moveTo(q.x, q.y))); o.closePath(); o.stroke(); o.restore();
      }
    }
    if (Tools.id !== 'ruler' && Ruler.isOn()) Ruler.overlay(o, false);
    Tools.drawOverlay(o);
    Selection.drawOverlay(o);
    const lock = Tools.lock;
    if (lock) {
      // Locked to the ruler: show the line being followed and keep the cursor on it until the pen lifts.
      const pts = lock.guide.outline().map((q) => this.toScreen(q.x, q.y));
      o.save();
      o.beginPath(); pts.forEach((q, i) => (i ? o.lineTo(q.x, q.y) : o.moveTo(q.x, q.y)));
      o.lineWidth = 1.5; o.setLineDash([4, 4]); o.strokeStyle = 'rgba(99,70,169,.55)'; o.stroke();
      o.restore();
      const c = this.toScreen(lock.at.x, lock.at.y);
      Tools.drawCursor(o, { sx: c.x, sy: c.y });
      o.save();
      o.beginPath(); o.arc(c.x, c.y, 3.5, 0, TAU);
      o.fillStyle = '#6346a9'; o.fill(); o.lineWidth = 1.5; o.strokeStyle = '#fff'; o.stroke();
      o.restore();
    } else if (this.hover && Prefs.d.cursor && this.mode !== 'pan' && this.mode !== 'gesture') Tools.drawCursor(o, this.hover);
  },

  /* ---------- input ---------- */
  pressure(e) {
    if (e.pointerType !== 'pen' || !Prefs.d.pressure) return 1;
    if (e.pressure > 0) { this.penPressure = e.pressure; this.penHasPressure = true; return e.pressure; }
    if (!this.penHasPressure) return 0.5; // a pen that doesn't report pressure
    // 0 while the pen is landing or lifting: a light touch to start, else keep the last pressure (no blob or dot).
    return e.type === 'pointerdown' ? 0.3 : this.penPressure || 0.3;
  },
  evt(e, base) {
    const sx = e.clientX - this.rect.left, sy = e.clientY - this.rect.top;
    let d = this.toDoc(sx, sy);
    // a layer moved by Mega Studio (pegs, camera view): drawing tools work in its own pixels, where you see it
    if (!(Tools.cur && Tools.cur.docSpace)) d = Mega.toLayer(d.x, d.y);
    return { x: d.x, y: d.y, sx, sy, pressure: this.pressure(e), type: e.pointerType, shift: base.shiftKey, alt: base.altKey, ctrl: base.ctrlKey || base.metaKey };
  },
  touches() { return [...this.pointers.values()].filter((p) => p.type === 'touch'); },
  isPalm(e) {
    if (!Prefs.d.stylusOnly) return false; // drawing with fingers: every touch counts
    if ([...this.pointers.values()].some((p) => p.type === 'pen')) return true;
    if (performance.now() - this.penSeen < this.PALM_MS) return true;
    return Math.max(e.width || 0, e.height || 0) >= this.PALM_SIZE;
  },
  /* What the view was before a touch started moving it, so a palm's move can be taken back. */
  keepView() { this.viewBefore = { zoom: this.zoom, panX: this.panX, panY: this.panY, rot: this.rot, t: performance.now() }; },
  restoreView() {
    const v = this.viewBefore;
    this.viewBefore = null;
    if (!v || (v.zoom === this.zoom && v.panX === this.panX && v.panY === this.panY && v.rot === this.rot)) return;
    Object.assign(this, { zoom: v.zoom, panX: v.panX, panY: v.panY, rot: v.rot });
    this.dirty(); Bus.emit('view');
  },
  /* iPad Safari sometimes never sends the lift (pointerup / pointercancel) when things go fast. Then the drawing
     thought the pen was still down and ignored every new line and finger for good (Luke, 2026-12-17: "if i start
     doing too much too quick than it breaks and freezes up"). There is only one pen and one mouse, so a new one
     going down means the old one is gone; a finger that sent nothing for 2 s is gone too. What it was drawing is
     finished, and it is forgotten. */
  dropStale(e) {
    const now = performance.now();
    this.palms.delete(e.pointerId);
    for (const [id, p] of [...this.pointers]) {
      const gone = id === e.pointerId || (e.pointerType !== 'touch' && p.type !== 'touch') || (p.type === 'touch' && now - p.seen > 2000);
      if (!gone) continue;
      this.pointers.delete(id);
      if (this.mode === 'tool' && id === this.toolPointer) {
        this.mode = this.toolPointer = null;
        const pend = this.pendingTouch;
        this.pendingTouch = null;
        try {
          if (pend) Tools.down(pend);
          this.rect = this.over.getBoundingClientRect();
          Tools.up(this.evt({ clientX: p.x, clientY: p.y, pointerType: p.type, pressure: 0, type: 'pointerup' }, {}));
        } catch (err) { try { Tools.cancelActive(); } catch (_) {} }
      } else if (this.mode === 'pan' && this.panStart && id === this.panStart.id) this.mode = null;
      if (this.mode === 'gesture' && this.touches().length < 2) { this.mode = null; this.gesture = null; }
    }
    if (!this.pointers.size && this.mode) { this.mode = this.toolPointer = this.pendingTouch = this.gesture = null; }
  },
  onDown(e) {
    if (!Doc.p) return;
    if (e.pointerType === 'pen') this.penSeen = performance.now();
    this.dropStale(e);
    // The pen goes first: a touch while the pen (or mouse) is down, or the resting hand, is ignored until it lifts.
    if (e.pointerType === 'touch' && ([...this.pointers.values()].some((p) => p.type !== 'touch') || this.isPalm(e))) { this.palms.add(e.pointerId); return; }
    if (e.pointerType === 'pen' && this.touches().length) {
      // The hand was already on the screen: it is a palm. Anything it moved in the last moment goes back.
      if (this.viewBefore && performance.now() - this.viewBefore.t < 900) this.restoreView();
      for (const [id, p] of this.pointers) if (p.type === 'touch') this.palms.add(id);
      this.cancelToolInput();
      this.pointers.clear();
      this.mode = this.gesture = this.panStart = null;
      this.over.style.cursor = '';
    }
    // First time a pen (Apple Pencil) draws: the pen draws, fingers move and zoom (palm rejection),
    // unless that setting was chosen by hand in Preferences.
    if (e.pointerType === 'pen' && !Prefs.d.stylusOnly && !Prefs.d.stylusChosen) {
      Prefs.d.stylusOnly = true; Prefs.d.stylusChosen = true; Prefs.save();
      UI.toast('Pen found: the pen draws, fingers move and zoom. You can change this in Preferences.', 4000);
    }
    this.rect = this.over.getBoundingClientRect();
    try { this.over.setPointerCapture(e.pointerId); } catch (_) {}
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, type: e.pointerType, time: performance.now(), seen: performance.now() });
    if (e.pointerType === 'touch') {
      this.hover = null;
      const n = this.touches().length;
      if (this.mode === 'gesture') {
        this.gesture.count = Math.max(this.gesture.count, n);
        if (n === 2) this.startGesture();
        return;
      }
      if (n >= 2) {
        this.cancelToolInput();
        this.startGesture();
        return;
      }
    }
    if (this.mode) return;
    if (Player.playing) Player.stop();
    const touchPan = e.pointerType === 'touch' && Prefs.d.stylusOnly && !(Mega.on() && Tools.cur?.touchEdits);
    if (e.button === 1 || Keys.space || Tools.id === 'hand' || touchPan) {
      this.mode = 'pan';
      // a finger only starts moving the drawing after it really moves (a resting hand jiggles a little)
      this.panStart = { x: e.clientX, y: e.clientY, px: this.panX, py: this.panY, id: e.pointerId, live: !touchPan };
      if (touchPan) this.keepView();
      this.over.style.cursor = 'grabbing';
      return;
    }
    const p = this.evt(e, e);
    if (e.button === 2) { if (Selection.floating && Selection.hit(p)) Selection.menu({ x: e.clientX, y: e.clientY }); else Tools.pickAt(p); return; }
    if (e.button > 0) return;
    if (e.altKey && Tools.isPaint()) { Tools.pickAt(p); return; }
    this.mode = 'tool'; this.toolPointer = e.pointerId;
    // A second finger may turn this into a navigation gesture. Let simple taps
    // finish before opening a text dialog or committing a bucket fill.
    if (e.pointerType === 'touch' && !Selection.floating) this.pendingTouch = p; // a selection takes the touch at once (hold = its menu)
    else Tools.down(p);
    this.dirtyOverlay();
  },
  cancelToolInput() {
    if (this.mode !== 'tool') return;
    Tools.cancelActive();
    if (Selection.drag && Selection.floating) {
      const { cx, cy, sx, sy, rot } = Selection.drag;
      Object.assign(Selection.floating, { cx, cy, sx, sy, rot });
      Selection.pointerUp();
    }
    this.pendingTouch = null;
    this.toolPointer = null;
  },
  onMove(e) {
    if (!Doc.p) return;
    if (e.pointerType === 'pen') this.penSeen = performance.now();
    if (this.palms.has(e.pointerId)) return;
    const pp = this.pointers.get(e.pointerId);
    if (pp) { pp.x = e.clientX; pp.y = e.clientY; pp.seen = performance.now(); }
    if (this.mode === 'gesture') {
      if (pp) {
        if (Math.hypot(pp.x - pp.x0, pp.y - pp.y0) > 8) this.gesture.tap = false;
        this.updateGesture();
      }
      return;
    }
    if (this.mode === 'pan') {
      if (e.pointerId !== this.panStart.id) return;
      const ps = this.panStart;
      if (!ps.live) {
        if (Math.hypot(e.clientX - ps.x, e.clientY - ps.y) < 12) return;
        Object.assign(ps, { live: true, x: e.clientX, y: e.clientY, px: this.panX, py: this.panY });
      }
      this.autoFit = false;
      this.panX = this.panStart.px + e.clientX - this.panStart.x;
      this.panY = this.panStart.py + e.clientY - this.panStart.y;
      this.dirty();
      return;
    }
    if (this.mode === 'tool') {
      if (e.pointerId !== this.toolPointer) return;
      if (this.pendingTouch) {
        if (Tools.isTapTool() || Math.hypot(pp.x - pp.x0, pp.y - pp.y0) < 3) return;
        Tools.down(this.pendingTouch);
        this.pendingTouch = null;
      }
      const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      if (list.length > 1) for (const ce of list) Tools.move(this.evt(ce, e));
      else Tools.move(this.evt(e, e));
      if (e.pointerType !== 'touch') this.setHover(e);
      return;
    }
    if (e.pointerType !== 'touch') this.setHover(e);
  },
  setHover(e) {
    if (!this.mode || !this.rect) this.rect = this.over.getBoundingClientRect();
    const r = this.rect;
    this.hover = { sx: e.clientX - r.left, sy: e.clientY - r.top };
    if (!this.mode) Tools.hover(this.evt(e, e));
    this.dirtyOverlay();
  },
  onUp(e, cancelled) {
    if (e.pointerType === 'pen') this.penSeen = performance.now();
    if (this.palms.delete(e.pointerId)) return;
    if (!this.pointers.delete(e.pointerId)) return;
    // iPadOS cancels a touch it decides was a palm: take back what it moved.
    // Only when the Pencil was just used (a palm): Safari on the iPad also cancels the fingers at the end of an ordinary
    // pinch, and taking that back made every zoom snap back to fit (Luke, 2026-12-08, Home Screen website copy).
    if (cancelled && e.type === 'pointercancel' && e.pointerType === 'touch' && (this.mode === 'gesture' || this.mode === 'pan') &&
        performance.now() - (this.penSeen || -1e9) < this.PALM_MS) this.restoreView();
    if (this.mode === 'gesture') {
      if (cancelled) this.gesture.tap = false;
      const remaining = this.touches().length;
      if (!remaining) this.endGesture();
      else if (remaining >= 2) this.startGesture();
      return;
    }
    if (this.mode === 'pan') {
      if (e.pointerId !== this.panStart.id) return;
      this.mode = null;
      this.over.style.cursor = Keys.space ? 'grab' : '';
      return;
    }
    if (this.mode === 'tool' && e.pointerId === this.toolPointer) {
      // finally: a tool that hits a problem must not leave the drawing thinking the pen is still down
      try {
        if (cancelled) this.cancelToolInput();
        else {
          if (this.pendingTouch) Tools.down(this.pendingTouch);
          Tools.up(this.evt(e, e));
        }
      } finally {
        this.mode = this.toolPointer = this.pendingTouch = null;
        this.dirtyOverlay();
      }
    }
  },
  startGesture() {
    const [a, b] = this.touches();
    const m = { x: (a.x + b.x) / 2 - this.rect.left, y: (a.y + b.y) / 2 - this.rect.top };
    const prior = this.gesture;
    if (!prior) this.keepView();
    this.mode = 'gesture';
    this.toolPointer = null;
    this.gesture = {
      d0: Math.hypot(b.x - a.x, b.y - a.y) || 1, a0: Math.atan2(b.y - a.y, b.x - a.x),
      ax: a.x, ay: a.y, bx: b.x, by: b.y,
      zoom0: this.zoom, rot0: this.rot, doc: this.toDoc(m.x, m.y),
      count: prior ? prior.count : 2, t0: prior ? prior.t0 : a.time, moved: prior ? prior.moved : false,
      // a two-finger tap: both fingers land together (a hand settling lands one part, then another)
      tap: prior ? prior.tap : Math.hypot(a.x - a.x0, a.y - a.y0) < 8 && Math.abs(b.time - a.time) < 250,
    };
  },
  updateGesture() {
    const g = this.gesture, t = this.touches();
    if (t.length < 2) return;
    const [a, b] = t;
    const d = Math.hypot(b.x - a.x, b.y - a.y), ang = Math.atan2(b.y - a.y, b.x - a.x);
    const m = { x: (a.x + b.x) / 2 - this.rect.left, y: (a.y + b.y) / 2 - this.rect.top };
    if (Math.max(Math.hypot(a.x - g.ax, a.y - g.ay), Math.hypot(b.x - g.bx, b.y - g.by)) > 8) g.moved = true;
    if (!g.moved) return;
    this.autoFit = false;
    this.zoom = clamp(g.zoom0 * d / g.d0, 0.05, 40);
    let rot = g.rot0 + (ang - g.a0) * 180 / Math.PI;
    const snap = Math.round(rot / 90) * 90;
    if (Math.abs(rot - snap) < 5) rot = snap;
    this.rot = rot;
    const s = this.toScreen(g.doc.x, g.doc.y);
    this.panX += m.x - s.x; this.panY += m.y - s.y;
    this.dirty(); Bus.emit('view');
  },
  endGesture() {
    const g = this.gesture;
    this.mode = null; this.gesture = null;
    this.over.style.cursor = Keys.space ? 'grab' : '';
    // Pinched back to about the whole drawing (or smaller): it snaps to fill the screen again (there is no Fit button).
    if (g && g.moved && this.rot % 360 === 0 && this.zoom < this.fitZoom(0) * 1.1) this.fit();
    if (g && g.tap && !g.moved && performance.now() - g.t0 < 400 && Prefs.d.twoFingerTap) {
      if (g.count === 2) History.undo();
      else if (g.count >= 3) History.redo();
    }
  },
  onWheel(e) {
    e.preventDefault();
    if (!Doc.p) return;
    this.rect = this.over.getBoundingClientRect();
    const sx = e.clientX - this.rect.left, sy = e.clientY - this.rect.top;
    if (e.altKey) { this.rotateBy(e.deltaY > 0 ? 5 : -5); return; }
    if (e.shiftKey) { this.autoFit = false; this.panX -= e.deltaY; this.dirty(); return; }
    const dy = e.deltaMode === 1 ? e.deltaY * 20 : e.deltaY;
    this.zoomAt(sx, sy, Math.exp(-clamp(dy, -200, 200) * 0.0016));
  },
};
