'use strict';
/* Mega Studio camera view, inspector and docked exposure sheet. */
Prefs.d.megaTab = 'move';
const MegaPanel = {
  TABS: [
    ['move', 'Move', 'move', 'Move a layer over time: keys, speed, depth, master controllers'],
    ['look', 'Look', 'sparkles', 'Effects and particles for this layer'],
    ['draw', 'Drawings', 'duplicate', 'Kept drawings (swaps), lip-sync, Xsheet'],
    ['scene', 'Scene', 'camera', 'Camera, light table, trace, linked colours'],
    ['nodes', 'Nodes', 'layers', 'Connect drawing and peg nodes'],
  ],
  TOOLS: [
    ['peg', 'Move', 'move', 'Move: move, turn, size or bend a layer over time (a key is made on the frame you are on)'],
    ['deform', 'Deform', 'grid', 'Deform: bend and stretch the selected layer with its mesh'],
    ['camera', 'Camera', 'camera', 'Camera: move, zoom or turn the camera over time'],
    ['trace', 'Trace', 'onion', 'Trace: move the onion skin to trace it somewhere else'],
  ],
  undo: null, busy: false, pending: false, raf: 0,

  init() {
    this.tab = this.TABS.some(([id]) => id === Prefs.d.megaTab) ? Prefs.d.megaTab : 'move';
    this.sections = new Map();
    this.el = h('aside', { id: 'megapanel', 'aria-label': 'Mega Studio' });
    $('#stage').after(this.el);
    this.drawingLabel = h('span', { class: 'mp-drawing-label mega-only' }, 'Drawing view');
    this.makeCamera();
    this.makeExposure();
    this.openBtn = h('button', { class: 'mp-open', title: 'Show the Mega panel', onclick: () => this.setOpen(true) }, icon('chevron-left'), h('span', null, 'Mega'));
    $('#stage').append(this.drawingLabel, this.openBtn);
    // the Mega tools, at the bottom of the tool column (shown in Mega Studio only)
    $('#toolbar .tool-rack').append(h('div', { class: 'mg-sep mega-only' }), ...this.TOOLS.map(([id, label, ic, title]) =>
      h('button', { class: 'tool mg-tool mega-only', dataset: { tool: id }, title, 'aria-label': label, onclick: () => this.pickTool(id) }, icon(ic), h('span', null, label))));
    // don't rebuild the panel under a finger that is dragging a slider or a curve handle
    this.el.addEventListener('pointerdown', () => { this.busy = true; }, true);
    const done = () => { if (!this.busy) return; this.busy = false; if (this.pending) this.soon(); };
    window.addEventListener('pointerup', done, true);
    window.addEventListener('pointercancel', done, true);
    Bus.on('tool', (id) => {
      if (!Mega.on()) return;
      if (id === 'peg' || id === 'deform') {
        this.tab = 'move';
        if (id === 'deform') this.scrollToSection = 'Mesh deformer';
      }
      else if (id === 'camera' || id === 'trace') this.tab = 'scene';
      else if (id === 'vector-pencil' || id === 'vector-points') this.tab = 'draw';
    });
    for (const ev of ['layer', 'frame', 'structure', 'project', 'tool', 'layerprops', 'mega-vector']) Bus.on(ev, () => this.soon());
    Bus.on('play', (on) => { if (!on) this.soon(); });
    this.sync();
  },
  open() { return Prefs.d.megaPanel !== false; },
  setOpen(on) { Prefs.d.megaPanel = on; Prefs.save(); this.sync(); },
  sync() {
    $('#editor').classList.toggle('mp-closed', !this.open());
    this.render();
    this.soonExposure();
  },
  makeCamera() {
    this.cameraCanvas = h('canvas', { class: 'checker', 'aria-label': 'Rendered camera preview', role: 'img' });
    this.cameraCtx = this.cameraCanvas.getContext('2d');
    this.cameraScreen = h('div', { class: 'mp-camera-screen' }, this.cameraCanvas);
    this.monitor = h('section', { class: 'mp-camera', 'aria-label': 'Camera view' },
      h('div', { class: 'mp-camera-head' }, h('h2', null, icon('camera'), 'Camera view'),
        h('button', { class: 'mp-camera-edit', title: 'Edit the camera', onclick: () => this.pickTool('camera') }, 'Edit camera')),
      this.cameraScreen);
    new ResizeObserver(([entry]) => {
      this.cameraSize = entry.contentRect;
      if (Mega.on() && this.open() && Doc.p) Stage.dirty();
    }).observe(this.cameraScreen);
  },
  renderCamera(live) {
    const p = Doc.p;
    if (!Mega.on() || !p) return;
    const label = Mega.stageCam() ? 'Through camera' : 'Drawing view';
    if (this.drawingLabel && this.drawingLabel.textContent !== label) this.drawingLabel.textContent = label;
    const box = this.cameraSize;
    if (!this.open() || !box?.width || !box.height || !this.monitor.isConnected) return;
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const scale = Math.min(box.width / p.width, box.height / p.height);
    const c = this.cameraCanvas, x = this.cameraCtx;
    const w = Math.max(1, Math.round(p.width * scale * dpr));
    const h = Math.max(1, Math.round(p.height * scale * dpr));
    if (c.width !== w || c.height !== h) {
      c.width = w; c.height = h;
      c.style.width = w / dpr + 'px'; c.style.height = h / dpr + 'px';
    }
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, w, h);
    x.setTransform(w / p.width, 0, 0, h / p.height, 0, 0);
    x.imageSmoothingEnabled = !Render.crisp(w / p.width);
    x.imageSmoothingQuality = 'high';
    const cam = Mega.camAt(Doc.fi);
    Render.drawBg(x, false, cam);
    Render.drawLayers(x, Doc.frame, live, null, { cam });
  },
  makeExposure() {
    this.exposureScroll = h('div', { class: 'mp-exposure-scroll' });
    this.exposureRange = h('button', { class: 'ib', title: 'Time a range', 'aria-label': 'Time a range', onclick: () => {
      Player.stop();
      if (Doc.active && !Tools.strokeActive) { Doc.compact(Doc.active); Doc.active = null; }
      const { cols, nums } = MegaPlus.exposureData(Doc.p);
      MegaPlus.exposureEditor(null, cols, nums, Doc.layer, Doc.fi);
    } }, icon('frames'));
    const sheet = h('aside', { class: 'mp-exposure mega-only', 'aria-label': 'Docked exposure sheet' },
      h('div', { class: 'mp-exposure-head' },
        h('button', { class: 'mp-exposure-open', title: 'Open full exposure sheet', onclick: () => MegaPlus.xsheet() }, icon('grid'), 'Exposure sheet', icon('chevron-right')),
        this.exposureRange), this.exposureScroll);
    $('#tl-scroll').after(sheet);
    sheet.addEventListener('wheel', (e) => e.stopPropagation());
    UI.dragScroll(this.exposureScroll);
    this.exposureScroll.addEventListener('pointerdown', () => { this.exposureBusy = true; });
    const release = () => { if (this.exposureBusy) { this.exposureBusy = false; this.soonExposure(); } };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    for (const ev of ['layer', 'frame']) Bus.on(ev, () => this.soonExposure());
    for (const ev of ['structure', 'content', 'layerprops', 'project']) Bus.on(ev, () => {
      this.exposureData = null;
      this.soonExposure();
    });
    Bus.on('history', () => {
      if (Doc.p) return;
      this.exposureData = this.exposureView = null;
      this.exposureScroll.replaceChildren();
    });
  },
  soonExposure() {
    if (!Mega.on() || !Doc.p || this.exposureRaf || this.exposureBusy) return;
    this.exposureRaf = requestAnimationFrame(() => {
      this.exposureRaf = 0;
      if (Mega.on() && Doc.p && !this.exposureBusy) this.renderExposure();
    });
  },
  renderExposure() {
    const p = Doc.p, selected = Doc.layer;
    const data = this.exposureData ||= MegaPlus.exposureData(p);
    const prev = this.exposureView;
    if (prev?.data === data && prev.fi === Doc.fi && prev.layer === selected) return;
    this.exposureView = { data, fi: Doc.fi, layer: selected };
    const { cols, nums } = data;
    this.exposureRange.disabled = !cols.length;
    if (!cols.length) {
      this.exposureScroll.replaceChildren(h('p', { class: 'mp-exposure-empty' }, 'Add a drawing layer to see its exposures.'));
      return;
    }
    const go = (i, l) => { Player.stop(); Doc.go(i, p.layers.indexOf(l)); };
    const head = h('tr', null, h('th', { scope: 'col' }, 'Frame'), ...cols.map((l) =>
      h('th', { scope: 'col', class: l === selected ? 'on' : '' }, h('button', {
        title: l.name, onclick: () => go(Doc.fi, l),
      }, l.name))));
    const rows = [], start = Math.max(0, Math.min(Doc.fi - 1, p.frames.length - 4));
    for (let i = start; i < Math.min(start + 4, p.frames.length); i++) {
      rows.push(h('tr', { class: i === Doc.fi ? 'on' : '' },
        h('th', { scope: 'row' }, (i + 1) + (p.frames[i].hold > 1 ? ' ×' + p.frames[i].hold : '')),
        ...cols.map((l) => {
          const { number, held, label } = MegaPlus.exposureAt(p, nums, l, i);
          const current = i === Doc.fi && l === selected;
          return h('td', { class: current ? 'mp-exposure-current' : '' },
            h('button', { class: held ? 'held' : '', 'aria-current': current ? 'true' : null,
              'aria-label': `${l.name}, frame ${i + 1}, ${held ? 'holds ' : ''}${number ? 'drawing ' + number : 'blank'}`,
              onclick: () => go(i, l) }, label || '·'));
        })));
    }
    const wrap = this.exposureScroll;
    const left = wrap.scrollLeft;
    const table = h('table', { class: 'mp-exposure-table' }, h('thead', null, head), h('tbody', null, rows));
    wrap.replaceChildren(table);
    const row = table.tBodies[0].rows[Doc.fi - start];
    wrap.scrollTop = row ? Math.max(0, row.offsetTop + row.offsetHeight - wrap.clientHeight) : 0;
    wrap.scrollLeft = left;
    if (selected !== prev?.layer) {
      const cell = head.querySelector('.on');
      if (cell && (cell.offsetLeft + cell.offsetWidth > wrap.scrollLeft + wrap.clientWidth ||
          cell.offsetLeft < wrap.scrollLeft + head.cells[0].offsetWidth)) wrap.scrollLeft = Math.max(0, cell.offsetLeft - head.cells[0].offsetWidth);
    }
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
    this.el.replaceChildren(this.monitor, head, tabs, this.body, this.divider);
    this.sizeDock();
    // a slider let go: one undo step for what it changed
    for (const i of this.body.querySelectorAll('input[type=range]')) i.addEventListener('change', () => this.undo && this.undo.flush('Change'));
    this.body.scrollTop = keep;
    if (this.scrollToSection) {
      const section = [...this.body.children].find((el) => el.dataset.section === this.scrollToSection);
      if (section) this.body.scrollTop += section.getBoundingClientRect().top - this.body.getBoundingClientRect().top;
      this.scrollToSection = null;
    }
    this.shownTab = this.tab;
  },
  sec(title, ...kids) {
    const key = this.tab + '/' + title;
    const open = this.sections.get(key) ?? !['Master controllers', 'Depth', 'Drawing help'].includes(title);
    const summary = h('summary', null, title, icon('chevron-down'));
    const section = h('details', { class: 'mp-sec mp-fold', dataset: { section: title }, open },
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
    return [
      this.sec('Move ' + t.name,
        Tools.id === 'peg' ? this.note('Drag the drawing to move it. Corners: size · yellow dot: turn · blue dot: bend · green dot: the point it turns around. Each drag makes a key on this frame.')
          : this.big('move', 'Use the Move tool', () => this.pickTool('peg')),
        this.keys(ct)),
      this.sec('Speed', this.big('curve', 'Function editor', () => MegaChannels.open('peg')), Mega.curveBody(ct)),
      this.sec('Mesh deformer', MegaDeform.body(Doc.layer)),
      this.sec('Depth', MegaCamera.depthControls(t)),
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
      this.sec('Vector ink', MegaVector.controls()),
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
        this.keys(ct), MegaCamera.controls(),
        UI.toggle({ label: 'Look through the camera', value: !!Prefs.d.camView, onChange: (v) => { Prefs.d.camView = v; Prefs.save(); Stage.dirty(); } })),
      this.sec('Camera speed', this.big('curve', 'Function editor', () => MegaChannels.open('camera')), Mega.curveBody(ct)),
      this.sec('Multiplane', MegaCamera.planes()),
      this.sec('Drawing help',
        UI.toggle({ label: 'Light table: fade the other layers', value: !!Prefs.d.lightTable, onChange: (v) => { Prefs.d.lightTable = v; Prefs.save(); Stage.dirty(); } }),
        h('div', { class: 'mg-row' },
          h('button', { class: 'btn small' + (Tools.id === 'trace' ? ' on' : ''), onclick: () => this.pickTool('trace') }, icon('onion'), 'Trace tool'),
          h('button', { class: 'btn small', disabled: !MegaFx.trace, onclick: () => { MegaFx.trace = null; Render.onionCache.clear(); Stage.dirty(); this.render(); } }, icon('refresh'), 'Put the onion skin back'))),
      this.sec('Colours', this.note('Every colour in your animation: change one on every frame at once.'), this.big('palette', 'Linked colours…', () => MegaPlus.colours())),
    ];
  },
  nodes() { return [MegaNetwork.dock()]; },
};
