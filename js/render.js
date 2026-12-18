'use strict';
/* Compositing: background + layers (+ onion skins) into a canvas. All drawing here is in project pixels. */
const ONION_PREV = '#2f6bff';
const ONION_NEXT = '#ff3b3b';

const Render = {
  onionCache: new Map(),

  drawBg(ctx, transparent = false, cam = null) {
    const p = Doc.p;
    if (transparent) return;
    if (!p.bg.transparent) { ctx.fillStyle = p.bg.color; ctx.fillRect(0, 0, p.width, p.height); }
    if (p.bg.image) {
      const r = fitRect(p.bg.image.width, p.bg.image.height, p.width, p.height, p.bg.fit);
      if (cam) { const M = Mega.camMatrix(cam); ctx.save(); ctx.transform(M.a, M.b, M.c, M.d, M.e, M.f); }
      ctx.drawImage(p.bg.image, r.x, r.y, r.w, r.h);
      if (cam) ctx.restore();
    }
  },
  drawCell(ctx, cell) {
    if (cell && cell.canvas) ctx.drawImage(cell.canvas, cell.x, cell.y);
  },
  /* live = {layer, canvas}: a full-size canvas to draw instead of that layer's cell (stroke preview), or
     { map: Map(layer → canvas) } for several layers (a lasso over a closed group). */
  /* Groups: a group draws nothing itself unless it is a rigged character (then it draws all its parts, posed).
     Layers inside groups (at any depth) take their groups' visibility and opacity. only: just this layer, or
     this group with everything in it. */
  /* opts (Mega Studio): { cam: true = through the camera, fade: light table (other rows faded), fi: frame index } */
  drawLayers(ctx, frame, live = null, only = null, opts = {}) {
    const fi = opts.fi ?? Mega.index(frame), cam = opts.cam ? (typeof opts.cam === 'object' ? opts.cam : Mega.camAt(fi)) : null;
    const row = opts.fade ? Doc.closedRowOf(Doc.layer) || Doc.layer : null;
    for (const l of Doc.p.layers) {
      const anc = l.parent ? Doc.ancestors(l) : [];
      const shown = only ? l === only || anc.includes(only) : l.visible && anc.every((g) => g.visible);
      if (!shown) continue;
      const drawnByRig = anc.some((g) => g.rig && !Rig.flat(g));
      ctx.globalAlpha = l.opacity * anc.reduce((a, g) => a * g.opacity, 1) * (row && l !== row && !Doc.isUnder(l, row) ? 0.3 : 1);
      ctx.globalCompositeOperation = opts.matteRoot === l ? 'source-over' : l.blend || 'source-over';
      if (l.kind === 'group') {
        if (l.rig && !drawnByRig && !Rig.flat(l)) {
          const M = Mega.matrix(l, fi, cam);
          if (M) { ctx.save(); ctx.transform(M.a, M.b, M.c, M.d, M.e, M.f); }
          Rig.draw(ctx, l, frame);
          if (M) ctx.restore();
        }
        continue;
      }
      if (drawnByRig && only !== l) continue; // its character draws it
      const lc = live && (live.map ? live.map.get(l) : live.layer === l ? live.canvas : null);
      const draw = (c) => {
        if (lc) c.drawImage(lc, 0, 0);
        else if (l.rig) Rig.draw(c, l, frame);
        else this.drawCell(c, Doc.riggedGroupOf(l) ? Doc.shownCell(frame, l) : frame.cells[l.id]);
      };
      // Mega Studio: moved by pegs / the camera, effects, particles, bending
      const M = Mega.matrix(l, fi, cam);
      if (M) { ctx.save(); ctx.transform(M.a, M.b, M.c, M.d, M.e, M.f); }
      if (MegaFx.special(l, fi)) MegaFx.drawLayer(ctx, l, frame, fi, draw, { cam, live, matteStack: opts.matteStack });
      else draw(ctx);
      if (M) ctx.restore();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  },
  /* A whole frame as a new (or given) canvas. */
  frame(frame, { scale = 1, transparent = false, canvas = null } = {}) {
    const p = Doc.p;
    const c = canvas || createCanvas(p.width * scale, p.height * scale);
    const x = c.getContext('2d');
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
    x.clearRect(0, 0, c.width, c.height);
    x.setTransform(c.width / p.width, 0, 0, c.height / p.height, 0, 0);
    x.imageSmoothingEnabled = !this.crisp(c.width / p.width);
    x.imageSmoothingQuality = 'high';
    // through the camera (Mega Studio), when it has keys
    const cam = Mega.camAt(Mega.index(frame));
    this.drawBg(x, transparent, cam);
    this.drawLayers(x, frame, null, null, { cam });
    x.setTransform(1, 0, 0, 1, 0, 0);
    return c;
  },
  /* Enlarging by k: keep hard pixel edges for pixel art and for 2× or more, smooth otherwise. */
  crisp(k) { return k > 1.001 && (k >= 2 || (Doc.p && Doc.p.mode === 'pixel')); },
  /* A frame drawn into a canvas of another shape (export for another mode).
     fit: 'blur' (whole frame over a blurred copy), 'fit' (whole frame, background colour around it),
     'fill' (zoomed in to fill, edges cut off). */
  fitted(frame, canvas, fit = 'blur', transparent = false) {
    const p = Doc.p, W = canvas.width, H = canvas.height;
    let src = this._fitSrc;
    if (!src || src.width !== p.width || src.height !== p.height) src = this._fitSrc = createCanvas(p.width, p.height);
    this.frame(frame, { canvas: src, transparent });
    const x = canvas.getContext('2d');
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
    x.clearRect(0, 0, W, H);
    const r = fitRect(p.width, p.height, W, H, fit === 'fill' ? 'cover' : 'contain');
    if (fit === 'blur' && !transparent) {
      // blur a tiny copy, then stretch it: cheap enough to do for every video frame
      const sw = Math.max(4, Math.round(W / 24)), sh = Math.max(4, Math.round(H / 24));
      let s = this._fitBlur;
      if (!s || s.width !== sw || s.height !== sh) s = this._fitBlur = createCanvas(sw, sh);
      const sx = s.getContext('2d'), cr = fitRect(p.width, p.height, sw, sh, 'cover');
      sx.setTransform(1, 0, 0, 1, 0, 0);
      sx.clearRect(0, 0, sw, sh);
      sx.imageSmoothingEnabled = true; sx.imageSmoothingQuality = 'high';
      sx.filter = 'blur(1.2px)';
      sx.drawImage(src, cr.x - 3, cr.y - 3, cr.w + 6, cr.h + 6);
      sx.filter = 'none';
      x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
      x.drawImage(s, 0, 0, W, H);
      x.fillStyle = 'rgba(0,0,0,.2)';
      x.fillRect(0, 0, W, H);
    } else if (fit === 'fit' && !transparent && !p.bg.transparent) {
      x.fillStyle = p.bg.color;
      x.fillRect(0, 0, W, H);
    }
    x.imageSmoothingEnabled = !this.crisp(r.w / p.width);
    x.imageSmoothingQuality = 'high';
    x.drawImage(src, r.x, r.y, r.w, r.h);
    return canvas;
  },
  thumb(frame, canvas) { this.frame(frame, { canvas }); },
  async projectThumb() {
    const p = Doc.p;
    const s = Math.min(1, 360 / Math.max(p.width, p.height));
    return canvasToBlob(this.frame(p.frames[0], { scale: s }), 'image/png');
  },

  /* Onion skin of a frame (all visible layers, optionally tinted), cached until it changes. */
  onion(frame, tint, layerOnly) {
    const p = Doc.p;
    const held = p.layers.some((l) => l.kind === 'group' && l.rig) ? '|' + Doc.rev : '';
    const key = frame.v + held + '|' + Doc.layersRev + '|' + tint + '|' + (layerOnly ? Doc.layer.id : '') + '|' + p.width + 'x' + p.height;
    const hit = this.onionCache.get(frame.id);
    if (hit && hit.key === key) { this.onionCache.delete(frame.id); this.onionCache.set(frame.id, hit); return hit.canvas; }
    const c = hit && hit.canvas.width === p.width && hit.canvas.height === p.height ? hit.canvas : createCanvas(p.width, p.height);
    const x = c.getContext('2d');
    x.globalCompositeOperation = 'source-over'; x.globalAlpha = 1;
    x.clearRect(0, 0, c.width, c.height);
    this.drawLayers(x, frame, null, layerOnly ? Doc.layer : null);
    // leave out solid bucket paint (fill.js FILL_A): the faint frame shows the lines, not big areas of colour
    const img = x.getImageData(0, 0, c.width, c.height), d = img.data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] === Fill.FILL_A) { d[i] = 0; n++; }
    if (n) x.putImageData(img, 0, 0);
    if (tint) {
      x.globalCompositeOperation = 'source-in';
      x.fillStyle = tint;
      x.fillRect(0, 0, c.width, c.height);
      x.globalCompositeOperation = 'source-over';
    }
    this.onionCache.delete(frame.id);
    this.onionCache.set(frame.id, { key, canvas: c });
    while (this.onionCache.size > (SMALL_MEMORY ? 3 : 12)) this.onionCache.delete(this.onionCache.keys().next().value);
    return c;
  },
  drawOnion(ctx) {
    const p = Doc.p, o = p.settings.onion;
    if (!o.on) return;
    const n = p.frames.length, fi = Doc.fi;
    const pass = (k, total, color, dir) => {
      const j = fi + dir * k;
      if (j < 0 || j >= n) return;
      ctx.globalAlpha = o.opacity * (1 - (k - 1) / total);
      const t = MegaFx.trace; // shift and trace: the onion skin moved somewhere else
      if (t) { const M = MegaFx.traceMatrix(t); ctx.save(); ctx.transform(M.a, M.b, M.c, M.d, M.e, M.f); }
      ctx.drawImage(this.onion(p.frames[j], o.tint ? color : null, o.layerOnly), 0, 0);
      if (t) ctx.restore();
    };
    for (let k = o.before; k >= 1; k--) pass(k, o.before, ONION_PREV, -1);
    for (let k = o.after; k >= 1; k--) pass(k, o.after, ONION_NEXT, 1);
    ctx.globalAlpha = 1;
  },

  /* Colour of one pixel of the current frame (with background unless layerOnly). */
  pixel(x, y, layerOnly) {
    const c = this._px || (this._px = createCanvas(1, 1));
    const g = this._pxx || (this._pxx = c.getContext('2d', { willReadFrequently: true }));
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, 1, 1);
    g.setTransform(1, 0, 0, 1, -x, -y);
    if (!layerOnly) this.drawBg(g);
    this.drawLayers(g, Doc.frame, null, layerOnly ? Doc.layer : null);
    g.setTransform(1, 0, 0, 1, 0, 0);
    return g.getImageData(0, 0, 1, 1).data;
  },
  /* Full-size pixels of the visible layers (no background) – used by fill and magic wand. */
  layersImageData(frame) {
    const p = Doc.p;
    const c = createCanvas(p.width, p.height), x = c.getContext('2d', { willReadFrequently: true });
    this.drawLayers(x, frame);
    return x.getImageData(0, 0, p.width, p.height);
  },
};
