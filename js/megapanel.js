'use strict';
/* The Mega panel and the Mega tools (Mega Studio only). Luke, 2026-12-09: "rearrange everything so it is nice and
   easy to use". Instead of one long bar of buttons over the drawing:
   - the tools you use ON the drawing (Move, Camera, Trace) sit in the tool column on the left, under a line;
   - everything else is in a panel on the right that stays open while you work, so you see each change on the drawing.
     It has four tabs: Move (keys, speed curve, depth, master controllers), Look (effects, particles), Drawings
     (swaps, lip-sync, Xsheet) and Scene (camera, light table, trace, linked colours). Picking Move switches to the
     Move tab, Camera and Trace to Scene. The arrow at its top hides it; the Mega button on the drawing brings it back
     (Prefs.d.megaPanel, Prefs.d.megaTab).
   - the timeline shows a ◆ on frames where the row has a move key, and a camera on the frame ruler where the camera
     has a key (timeline.js, Mega Studio only).
   Sliders change things live; MegaPanel.undo makes one undo step when you let go. */
const MegaPanel = {
  TABS: [
    ['move', 'Move', 'move', 'Move a layer over time: keys, speed, depth, master controllers'],
    ['look', 'Look', 'sparkles', 'Effects and particles for this layer'],
    ['draw', 'Drawings', 'duplicate', 'Kept drawings (swaps), lip-sync, Xsheet'],
    ['scene', 'Scene', 'camera', 'Camera, light table, trace, linked colours'],
  ],
  TOOLS: [
    ['peg', 'Move', 'move', 'Move: move, turn, size or bend a layer over time (a key is made on the frame you are on)'],
    ['camera', 'Camera', 'camera', 'Camera: move, zoom or turn the camera over time'],
    ['trace', 'Trace', 'onion', 'Trace: move the onion skin to trace it somewhere else'],
  ],
  undo: null, busy: false, pending: false, raf: 0,

  init() {
    this.tab = Prefs.d.megaTab || 'move';
    this.sections = new Map();
    this.el = h('aside', { id: 'megapanel', 'aria-label': 'Mega Studio' });
    $('#stage').after(this.el);
    this.openBtn = h('button', { class: 'mp-open', title: 'Show the Mega panel', onclick: () => this.setOpen(true) }, icon('chevron-left'), h('span', null, 'Mega'));
    $('#stage').append(this.openBtn);
    // the Mega tools, at the bottom of the tool column (shown in Mega Studio only)
    $('#toolbar .tool-rack').append(h('div', { class: 'mg-sep mega-only' }), ...this.TOOLS.map(([id, label, ic, title]) =>
      h('button', { class: 'tool mg-tool mega-only', dataset: { tool: id }, title, 'aria-label': label, onclick: () => this.pickTool(id) }, icon(ic), h('span', null, label))));
    // don't rebuild the panel under a finger that is dragging a slider or a curve handle
    this.el.addEventListener('pointerdown', () => { this.busy = true; }, true);
    const done = () => { if (!this.busy) return; this.busy = false; if (this.pending) this.soon(); };
    window.addEventListener('pointerup', done, true);
    window.addEventListener('pointercancel', done, true);
    Bus.on('tool', (id) => { if (id === 'peg') this.tab = 'move'; else if (id === 'camera' || id === 'trace') this.tab = 'scene'; });
    for (const ev of ['layer', 'frame', 'structure', 'project', 'tool', 'layerprops']) Bus.on(ev, () => this.soon());
    Bus.on('play', (on) => { if (!on) this.soon(); });
    this.sync();
  },
  open() { return Prefs.d.megaPanel !== false; },
  setOpen(on) { Prefs.d.megaPanel = on; Prefs.save(); this.sync(); },
  sync() {
    $('#editor').classList.toggle('mp-closed', !this.open());
    this.render();
  },
  makeDivider() {
    const dock = this.el, editor = $('#editor');
    const grip = h('div', { class: 'mp-divider', role: 'separator', tabindex: 0,
      'aria-label': 'Resize Mega inspector', 'aria-controls': 'megapanel', title: 'Drag to resize the inspector. Double-click to reset.' });
    const vertical = () => !matchMedia('(orientation: portrait) and (min-width: 601px)').matches;
    const bounds = (side) => side ? [240, Math.max(240, Math.min(580, innerWidth * .5))] :
      [160, Math.max(160, $('#workspace').clientHeight - 160)];
    const measure = (side) => side ? dock.offsetWidth : dock.offsetHeight;
    const apply = () => {
      if (!Mega.on() || !this.open()) return;
      const side = vertical(), [min, max] = bounds(side);
      const saved = Prefs.d[side ? 'megaWidth' : 'megaHeight'];
      editor.style.removeProperty(side ? '--mp-h' : '--mp-w');
      const prop = side ? '--mp-w' : '--mp-h';
      if (Number.isFinite(saved)) editor.style.setProperty(prop, Math.round(clamp(saved, min, max)) + 'px');
      else editor.style.removeProperty(prop);
      grip.setAttribute('aria-orientation', side ? 'vertical' : 'horizontal');
      grip.setAttribute('aria-valuemin', min);
      grip.setAttribute('aria-valuemax', Math.round(max));
      grip.setAttribute('aria-valuenow', measure(side));
    };
    this.sizeDock = apply;
    const resize = (size) => {
      const side = vertical(), [min, max] = bounds(side);
      Prefs.d[side ? 'megaWidth' : 'megaHeight'] = Math.round(clamp(size, min, max));
      apply();
    };
    let drag = null;
    const direction = () => vertical() && document.documentElement.classList.contains('lefty') ? 1 : -1;
    grip.onpointerdown = (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      drag = { id: e.pointerId, start: vertical() ? e.clientX : e.clientY, size: measure(vertical()) };
      grip.setPointerCapture(e.pointerId);
    };
    grip.onpointermove = (e) => {
      if (drag?.id === e.pointerId) resize(drag.size + direction() * ((vertical() ? e.clientX : e.clientY) - drag.start));
    };
    grip.onlostpointercapture = () => { if (drag) { drag = null; Prefs.save(); } };
    grip.ondblclick = () => { delete Prefs.d[vertical() ? 'megaWidth' : 'megaHeight']; apply(); Prefs.save(); };
    grip.onkeydown = (e) => {
      const keys = vertical() ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
      if (!keys.includes(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      resize(measure(vertical()) + (e.key === keys[0] ? -1 : 1) * direction() * (e.shiftKey ? 64 : 16));
      Prefs.save();
    };
    new ResizeObserver(apply).observe($('#workspace'));
    return grip;
  },
  pickTool(id) {
    Player.stop();
    if (Tools.id === id) { // tapping the picked tool again: nothing picked (like the other tools)
      if (id === 'trace') { MegaFx.trace = null; Render.onionCache.clear(); Stage.dirty(); }
      Tools.none();
      return;
    }
    Tools.set(id);
    if (!this.open()) this.setOpen(true);
  },
  soon() {
    if (!Mega.on() || !Doc.p || this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (Player.playing) return;
      if (this.busy) { this.pending = true; return; }
      this.render();
    });
  },
  render() {
    if (!this.el) return;
    this.pending = false;
    if (this.undo) this.undo.flush('Change');
    if (!Mega.on() || !Doc.p || !this.open()) {
      this.el.replaceChildren(); this.undo = null;
      $('#editor').style.removeProperty('--mp-w'); $('#editor').style.removeProperty('--mp-h');
      return;
    }
    this.undo = Mega.liveUndo();
    const t = Mega.target(), keep = this.body && this.shownTab === this.tab ? this.body.scrollTop : 0;
    const head = h('div', { class: 'mp-head' },
      h('div', { class: 'mp-who' }, icon(t && t.kind === 'group' ? 'folder' : 'layers'),
        h('div', { class: 'mp-context' }, h('b', { title: t?.name }, t?.name || 'Scene'), h('span', { class: 'mp-time' }, 'Frame ' + (Doc.fi + 1)))),
      h('button', { class: 'btn mp-views', 'aria-haspopup': 'menu', onclick: (e) => this.views(e.currentTarget) },
        'Views', icon('chevron-down')),
      h('button', { class: 'ib mp-hide', title: 'Hide the Mega panel', 'aria-label': 'Hide the Mega panel', onclick: () => this.setOpen(false) }, icon('chevron-right')));
    const tabs = h('div', { class: 'mp-tabs', role: 'tablist' }, ...this.TABS.map(([id, label, ic, title]) =>
      h('button', { class: 'mp-tab' + (id === this.tab ? ' on' : ''), role: 'tab', 'aria-selected': String(id === this.tab), title,
        onclick: () => { this.tab = id; Prefs.d.megaTab = id; Prefs.save(); this.render(); } }, icon(ic), h('span', null, label))));
    this.body = h('div', { class: 'mp-body', role: 'tabpanel' }, ...(this[this.tab] ? this[this.tab]() : []));
    if (!this.divider) this.divider = this.makeDivider();
    this.el.replaceChildren(head, tabs, this.body, this.divider);
    this.sizeDock();
    // a slider let go: one undo step for what it changed
    for (const i of this.body.querySelectorAll('input[type=range]')) i.addEventListener('change', () => this.undo && this.undo.flush('Change'));
    this.body.scrollTop = keep;
    this.shownTab = this.tab;
  },
  sec(title, ...kids) {
    const key = this.tab + '/' + title;
    const open = this.sections.get(key) ?? !['Master controllers', 'Depth', 'Drawing help'].includes(title);
    const summary = h('summary', null, title, icon('chevron-down'));
    const section = h('details', { class: 'mp-sec mp-fold', open },
      summary, h('div', { class: 'mp-section-content' }, ...kids));
    summary.onclick = () => this.sections.set(key, !section.open);
    section.ontoggle = () => { if (section.isConnected) this.sections.set(key, section.open); };
    return section;
  },
  note(text) { return h('p', { class: 'mg-note' }, text); },
  big(ic, label, fn, on = false) { return h('button', { class: 'btn mp-big' + (on ? ' on' : ''), onclick: fn }, icon(ic), label); },

  views(anchor) {
    if (!Mega.on() || !Doc.p) return;
    UI.menu(anchor, [
      { label: 'Function editor', icon: 'curve', onClick: () => MegaChannels.open() },
      { label: 'Exposure sheet', icon: 'grid', onClick: () => MegaPlus.xsheet() },
      { label: 'Scene graph', icon: 'layers', onClick: () => MegaNetwork.open() },
      { label: 'Scene markers', icon: 'target', onClick: () => MegaMarkers.open() },
      '-',
      { label: 'Contour drawing', icon: 'pencil', onClick: () => MegaContour.open() },
      { label: 'Animation clips', icon: 'film', onClick: () => MegaTemplates.open() },
    ]);
  },

  /* the keys of a track: where they are (tap = go there), and make / remove one on this frame */
  keys(ct) {
    const list = Mega.keyList(ct.track), here = list.find((q) => q.i === Doc.fi), cam = ct.kind === 'camera';
    const make = () => {
      if (cam) Mega.setCamKey(Doc.fi, Mega.camAt(Doc.fi) || Mega.CAM0());
      else Mega.setPegKey(ct.owner, Doc.fi, Mega.pegAt(ct.owner, Doc.fi) || { ...Mega.PEG0 }, 'Key');
    };
    return h('div', { class: 'mg-col' },
      this.note(!list.length ? 'No keys yet.' : here ? `Key on this frame (${Doc.fi + 1}).` : `No key on frame ${Doc.fi + 1}: it is filled in from the keys around it.`),
      list.length ? h('div', { class: 'mp-keys' }, ...list.map((q) => h('button', { class: 'mp-key' + (q.i === Doc.fi ? ' on' : ''), title: 'Go to frame ' + (q.i + 1), onclick: () => { Player.stop(); Doc.go(q.i); } }, h('i', { class: 'mp-dia' }), String(q.i + 1)))) : null,
      h('div', { class: 'mg-row' },
        h('button', { class: 'btn small', disabled: !!here, onclick: make }, icon('plus'), 'Key here'),
        h('button', { class: 'btn small', disabled: !here, onclick: () => Mega.editTrack(ct, 'Remove key', (tr) => { delete tr.keys[Mega.idOf(Doc.fi)]; }) }, icon('minus'), 'Remove key'),
        h('button', { class: 'btn small danger', disabled: !list.length, onclick: () => Mega.editTrack(ct, cam ? 'Reset camera' : 'Remove moves', (tr) => { tr.keys = {}; }) }, icon('trash'), cam ? 'Reset' : 'Remove all')));
  },

  /* ---------- tabs ---------- */
  move() {
    const t = Mega.target();
    if (!t) return [];
    if (t.rig) return [this.sec('Move', this.note(`"${t.name}" is a rigged character: pose it with the Rig tool. To move all of it, put it in a group and move the group.`))];
    const ct = { kind: 'peg', owner: t, track: t.peg || null, name: t.name };
    const undo = this.undo;
    return [
      this.sec('Move ' + t.name,
        Tools.id === 'peg' ? this.note('Drag the drawing to move it. Corners: size · yellow dot: turn · blue dot: bend · green dot: the point it turns around. Each drag makes a key on this frame.')
          : this.big('move', 'Use the Move tool', () => this.pickTool('peg')),
        this.keys(ct)),
      this.sec('Speed', Mega.curveBody(ct)),
      this.sec('Depth',
        this.note('Far away layers (sky, mountains) move less when the camera moves; near ones move more.'),
        UI.slider({ label: 'Distance', min: -50, max: 900, step: 10, value: Math.round((t.depth || 0) * 100),
          fmt: (v) => v === 0 ? 'normal' : v < 0 ? 'near' : (v / 100 + 1).toFixed(1) + '× far',
          onInput: (v) => { t.depth = v / 100 || undefined; if (!t.depth) delete t.depth; undo.mark('Depth'); Doc.markDirty(); Stage.dirty(); } })),
      this.sec('Master controllers', MegaPlus.controllersBody()),
    ];
  },
  look() {
    const l = Doc.layer;
    if (!l || l.kind === 'group' || l.rig) return [this.sec('Effects', this.note('Effects and particles go on one drawing layer. Open the group and pick one of its layers.'))];
    return [this.sec('Effects on ' + l.name, MegaFx.effectsBody(l)), this.sec('Particles on ' + l.name, MegaFx.particlesBody(l))];
  },
  draw() {
    const l = Doc.layer, ok = l && l.kind !== 'group' && !l.rig;
    return [
      this.sec(ok ? 'Drawings of ' + l.name : 'Drawings',
        this.note(ok ? 'Keep drawings (mouths, hands, eyes…) and tap one to put it on this frame.' : 'Pick a drawing layer (open the group and pick one of its layers).'),
        ok ? MegaPlus.swapsBody(l) : null),
      this.sec('Lip-sync', this.note('Picks the mouth for every frame from a sound. Keep the mouths first and name them A, B, C, D, E, F and X.'),
        this.big('mouth', 'Lip-sync…', () => MegaPlus.lipSync())),
      this.sec('Exposure sheet', this.note('See which drawing appears on each frame. Hold a drawing or repeat a sequence across a range.'), this.big('grid', 'Open exposure sheet', () => MegaPlus.xsheet())),
    ];
  },
  scene() {
    const ct = { kind: 'camera', track: Mega.camData(), name: 'Camera' };
    return [
      this.sec('Camera',
        Tools.id === 'camera' ? this.note('Drag the camera box to move it. Corners: zoom · yellow dot: turn. Each drag makes a key on this frame.')
          : this.big('camera', 'Use the Camera tool', () => this.pickTool('camera')),
        this.keys(ct),
        UI.toggle({ label: 'Look through the camera', value: !!Prefs.d.camView, onChange: (v) => { Prefs.d.camView = v; Prefs.save(); Stage.dirty(); } })),
      this.sec('Camera speed', Mega.curveBody(ct)),
      this.sec('Drawing help',
        UI.toggle({ label: 'Light table: fade the other layers', value: !!Prefs.d.lightTable, onChange: (v) => { Prefs.d.lightTable = v; Prefs.save(); Stage.dirty(); } }),
        h('div', { class: 'mg-row' },
          h('button', { class: 'btn small' + (Tools.id === 'trace' ? ' on' : ''), onclick: () => this.pickTool('trace') }, icon('onion'), 'Trace tool'),
          h('button', { class: 'btn small', disabled: !MegaFx.trace, onclick: () => { MegaFx.trace = null; Render.onionCache.clear(); Stage.dirty(); this.render(); } }, icon('refresh'), 'Put the onion skin back'))),
      this.sec('Colours', this.note('Every colour in your animation: change one on every frame at once.'), this.big('palette', 'Linked colours…', () => MegaPlus.colours())),
    ];
  },
};
