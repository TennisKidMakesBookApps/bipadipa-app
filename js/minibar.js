'use strict';
/* Layer cards (a small picture of a layer on a frame) and the Painting mode bar.
   Studio mode: the timeline at the bottom shows each layer as a card (timeline.js uses LayerCards).
   Painting mode (timeline hidden): a small bar at the bottom of the drawing, like FlipaClip's:
   the current layer's card (tap: the layers pop up, with + for a new layer), the frames of that layer, and play. */
const LayerCards = {
  /* Draw layer l on frame f into canvas c, scaled to fit (the canvas keeps its CSS size; the buffer follows it). */
  draw(c, l, f = Doc.frame) {
    if (!Doc.p || !c || !f) return;
    const p = Doc.p, dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, Math.round((c.clientWidth || 80) * dpr)), H = Math.max(1, Math.round((c.clientHeight || 40) * dpr));
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const x = c.getContext('2d');
    x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, W, H);
    const k = Math.min(W / p.width, H / p.height);
    x.setTransform(k, 0, 0, k, (W - p.width * k) / 2, (H - p.height * k) / 2);
    if (l.kind === 'group') Render.drawLayers(x, f, null, l);
    else if (l.rig) Rig.draw(x, l, f);
    else Render.drawCell(x, Doc.shownCell(f, l));
  },
  /* A card element: picture + name. */
  card(l, f, cls = '') {
    const pic = h('canvas', { class: 'lc-pic' });
    const el = h('span', { class: 'lcard ' + cls }, pic, h('b', null, l.name));
    requestAnimationFrame(() => this.draw(pic, l, f));
    return el;
  },
  /* The layers the timeline shows (not inside closed groups, no header for open groups), top first. */
  shown() { return Doc.p.layers.filter((l) => !Doc.isFolded(l) && !Doc.headless(l)).reverse(); },
};

const MiniBar = {
  init() {
    this.layerBtn = h('button', { class: 'mb-layer', title: 'Layers', onclick: (e) => this.layers(e.currentTarget) });
    this.strip = h('div', { class: 'mb-strip' });
    this.play = h('button', { class: 'mb-play', title: 'Play', onclick: () => Player.toggle() }, icon('play'));
    this.el = h('div', { id: 'minibar', class: 'hidden' }, this.layerBtn, this.strip, Selection.flipButton('mb-flip'), this.play);
    $('#stage').append(this.el);
    UI.dragScroll(this.strip, { y: false }); // slide the frames sideways with a finger or the Pencil
    const soon = () => { clearTimeout(this.t); this.t = setTimeout(() => this.render(), 90); };
    for (const ev of ['frame', 'content', 'structure', 'layer', 'layerprops', 'project']) Bus.on(ev, soon);
    Bus.on('play', (on) => { this.syncPlay(); if (!on) this.render(); });
  },
  syncPlay() { if (this.play) this.play.replaceChildren(icon(Player.playing ? 'pause' : 'play')); },
  render() {
    if (!this.el) return;
    const on = !!Prefs.d.painting && !!Doc.p;
    this.el.classList.toggle('hidden', !on);
    if (!on || Player.playing) return;
    const p = Doc.p, l = Doc.closedRowOf(Doc.layer) || Doc.layer, li = p.layers.indexOf(l); // a closed group is one row
    this.layerBtn.replaceChildren(LayerCards.card(l, Doc.frame));
    this.layerBtn.title = 'Layer: ' + l.name + ' (tap for all layers)';
    // the frames of this layer around the current one
    const from = Math.max(0, Doc.fi - 12), to = Math.min(p.frames.length - 1, Doc.fi + 12);
    const items = [];
    for (let i = from; i <= to; i++) {
      const b = h('button', { class: 'mb-frame' + (i === Doc.fi ? ' on' : ''), title: 'Frame ' + (i + 1), onclick: () => { Player.stop(); if (Timeline.pick) Timeline.pick(i, li); else if (!Timeline.tapFrame(b, i, li)) Doc.go(i); } }, // double-tap: Copy forward / back / Delete / Copy
        LayerCards.card(l, p.frames[i]), h('i', null, String(i + 1)));
      items.push(b);
    }
    items.push(h('button', { class: 'mb-add', title: 'New frame after this one', onclick: () => { Player.stop(); Doc.addFrame(Doc.fi + 1); } }, icon('plus')));
    this.strip.replaceChildren(...items);
    const cur = this.strip.querySelector('.on');
    if (cur) requestAnimationFrame(() => { this.strip.scrollLeft = cur.offsetLeft - this.strip.clientWidth / 2 + cur.offsetWidth / 2; });
    this.syncPlay();
  },
  /* The layers pop up above the bar: tap one to draw on it, the eye hides it, + adds a layer. */
  layers(anchor) {
    if (UI.floatOpenFor(anchor)) { UI.closeFloat(); return; }
    const list = h('div', { class: 'mb-layers' });
    const fill = () => {
      list.replaceChildren(...LayerCards.shown().map((l) => {
        const i = Doc.p.layers.indexOf(l), on = l === Doc.layer;
        const row = h('div', { class: 'mb-lrow' + (on ? ' on' : '') + (l.visible ? '' : ' off') },
          h('button', { class: 'mb-licon', title: 'Layer actions', onclick: (e) => { Doc.go(Doc.fi, i); LayersPanel.actions(e.currentTarget, l); } }, icon(l.kind === 'group' ? 'folder' : 'layers')),
          h('button', { class: 'mb-lpick', onclick: (e) => { Doc.go(Doc.fi, i); if (UI.twice('layer:' + l.id)) { LayersPanel.actions(e.currentTarget, l); return; } fill(); } }, LayerCards.card(l, Doc.frame), h('span', null, l.name)),
          h('button', { class: 'mb-leye', title: l.visible ? 'Hide' : 'Show', onclick: () => { Doc.layerProp(l, 'visible', !l.visible); fill(); } }, icon(l.visible ? 'eye' : 'eye-off')));
        return row;
      }), h('button', { class: 'mb-ladd', title: 'New layer', onclick: () => { Doc.addLayer(); fill(); } }, icon('plus')));
    };
    fill();
    UI.popover(anchor, list, 'mb-pop');
  },
};
