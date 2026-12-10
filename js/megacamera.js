'use strict';
/* Precision framing and layer depth controls for the existing Mega camera. */
const MegaCamera = {
  planesList: [['', 'Inherit / Normal'], ['-0.5', 'Foreground'], ['0.5', 'Midground'], ['2', 'Background'], ['6', 'Far background']],

  multiplier(depth) { return 1 / (1 + Math.max(-0.9, depth)); },
  depthLabel(depth) { return `${Number(this.multiplier(depth).toFixed(2))}× parallax`; },
  setDepth(layer, value) {
    if (value) layer.depth = value;
    else delete layer.depth;
  },
  depthSelect(layer) {
    const current = layer.depth ? String(layer.depth) : '';
    const options = this.planesList.some(([v]) => v === current) ? this.planesList :
      [...this.planesList, [current, 'Custom']];
    const s = UI.select({ options, value: current, onChange: (v) => {
      if (layer.locked) return;
      MegaPanel.undo.flush();
      Doc.change('Set camera plane', () => this.setDepth(layer, +v));
    } });
    s.disabled = !!layer.locked;
    s.setAttribute('aria-label', `Camera plane for ${layer.name}`);
    return s;
  },
  depthControls(layer) {
    const undo = MegaPanel.undo;
    const inherited = !layer.depth && Mega.depthOf(layer) !== 0;
    const slider = UI.slider({ label: 'Distance', min: -50, max: 900, step: 10, value: Math.round((layer.depth || 0) * 100),
      fmt: (v) => v === 0 ? 'Default' : v < 0 ? 'Near' : (v / 100 + 1).toFixed(1) + '× far',
      onInput: (v) => {
        if (layer.locked) return;
        this.setDepth(layer, v / 100);
        undo.mark('Depth'); Doc.markDirty(); Stage.dirty();
      },
    });
    slider.querySelector('input').disabled = !!layer.locked;
    return h('div', { class: 'mg-col mg-camera-controls' }, this.depthSelect(layer), slider,
      MegaPanel.note(`${this.depthLabel(Mega.depthOf(layer))}${inherited ? ' from its group' : ''}.`));
  },
  planes() {
    const rows = Doc.p.layers.map((layer, index) => ({ layer, index, depth: Mega.depthOf(layer) }));
    rows.sort((a, b) => a.depth - b.depth || b.index - a.index);
    return h('div', { class: 'mg-col mg-plane-list' },
      MegaPanel.note('Foreground layers travel faster than backgrounds as the camera moves.'),
      ...rows.map(({ layer, index, depth }) => h('div', { class: 'mg-plane-row' },
        h('button', { class: 'btn mg-plane-layer' + (Doc.layer === layer ? ' on' : ''), title: layer.name,
          onclick: () => { Player.stop(); Doc.go(Doc.fi, index); } },
          icon(layer.kind === 'group' ? 'folder' : 'layers'), h('span', null,
            h('b', null, layer.name), h('span', null, this.depthLabel(depth)))),
        this.depthSelect(layer))));
  },

  update(fi, channel, value, undo) {
    if (Player.playing) Player.stop();
    const settings = Doc.p.settings, scene = settings.mega || {};
    const camera = scene.camera || { keys: {} }, id = Mega.idOf(fi);
    const { x, y, z, r } = Mega.camAt(fi) || Mega.CAM0();
    const key = { e: 'smooth', ...camera.keys[id], x, y, z, r, [channel]: value };
    settings.mega = { ...scene, camera: { ...camera, keys: { ...camera.keys, [id]: key } } };
    undo.mark('Adjust camera'); Doc.markDirty(); Stage.dirty();
  },
  frameLayer(layer) {
    const b = Mega.bounds(layer, Doc.fi);
    if (!b) { UI.toast('There is no drawing to frame on this layer.'); return; }
    const base = Mega.CAM0(), v = Mega.camAt(Doc.fi) || base;
    const depth = Mega.depthOf(layer), f = this.multiplier(depth);
    const m = Mega.matrix(layer, Doc.fi, null);
    const turn = Mega.camMatrix({ ...base, r: v.r }, depth);
    const corners = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]].map(([x, y]) => {
      const q = MegaDeform.map(layer, Doc.fi, x, y) || { x, y };
      const pt = new DOMPoint(q.x, q.y);
      return turn.transformPoint(m ? m.transformPoint(pt) : pt);
    });
    const xs = corners.map((q) => q.x), ys = corners.map((q) => q.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const center = turn.inverse().transformPoint(new DOMPoint((x0 + x1) / 2, (y0 + y1) / 2));
    const fit = 0.84 * Math.min(Doc.p.width / Math.max(1, x1 - x0), Doc.p.height / Math.max(1, y1 - y0));
    Mega.setCamKey(Doc.fi, { ...v, x: base.x + (center.x - base.x) / f, y: base.y + (center.y - base.y) / f,
      z: clamp(1 + (fit - 1) / f, 0.05, 40) });
  },
  controls() {
    const fi = Doc.fi, layer = Doc.layer, { width, height } = Doc.p, undo = MegaPanel.undo;
    const base = Mega.CAM0(), value = Mega.camAt(fi) || base;
    const slider = (label, channel, v, limit, fmt, transform, step = 1) => UI.slider({
      label, min: Math.min(limit[0], Math.floor(v)), max: Math.max(limit[1], Math.ceil(v)), value: v, step, fmt,
      onInput: (n) => this.update(fi, channel, transform(n), undo),
    });
    const button = (label, fn, disabled = false) => h('button', { class: 'btn', disabled, onclick: () => {
      Player.stop(); undo.flush(); fn();
    } }, label);
    return h('div', { class: 'mg-col mg-camera-controls' },
      slider('Pan X', 'x', value.x - base.x, [-width, width], (v) => `${v} px`, (v) => v + base.x),
      slider('Pan Y', 'y', value.y - base.y, [-height, height], (v) => `${v} px`, (v) => v + base.y),
      slider('Zoom', 'z', Math.log2(value.z), [Math.log2(0.05), Math.log2(40)], (v) => `${Math.round(2 ** v * 100)}%`,
        (v) => clamp(2 ** v, 0.05, 40), 0.01),
      slider('Turn', 'r', value.r, [-180, 180], (v) => `${v}°`, (v) => v),
      h('div', { class: 'mg-row' },
        button('Frame layer', () => this.frameLayer(layer), !layer || layer.kind === 'group' || !!layer.rig),
        button('Center camera here', () => Mega.setCamKey(fi, base))));
  },
};
