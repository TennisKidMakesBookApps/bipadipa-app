'use strict';
/* Playback, frame thumbnails, sound tracks and the frame viewer. */
const Timeline = {
  slot: 80, starts: [0], audioVisible: false, selClip: null,
  playheadUnit: 0, scrollLeftSeen: 0, seeking: false,
  glideRequest: 0, wheelTravel: 0, coastTravel: 0, precisionWheel: false,
  lastWheelAt: -Infinity, wheelDirection: 0, wheelPace: 0,

  init() {
    this.ctrl = $('#tl-controls'); this.scroll = $('#tl-scroll'); this.inner = $('#tl-inner');
    this.ruler = $('#tl-ruler'); this.audioEl = $('#tl-audio'); this.head = $('#tl-head');
    this.layersEl = $('#tl-layers');
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.glideTick = now => this.advanceGlide(now);
    this.buildControls();
    Bus.on('project', () => { this.audioVisible = false; this.selClip = null; this.scroll.scrollTop = 0; this.setViewportLeft(0); this.rebuild(); });
    Bus.on('structure', () => this.rebuild());
    this.buildResizer();
    Bus.on('frame', () => { this.setCurrent(); this.cardsSoon(); });
    Bus.on('content', () => this.cardsSoon());
    Bus.on('layer', () => this.selectLayerCell(true));
    Bus.on('content', () => this.scheduleLayerWindow());
    Bus.on('layerprops', () => {
      this.layerRows.forEach(row => this.syncLayerHead(row));
      this.scheduleLayerWindow();
    });
    this.scroll.addEventListener('scroll', () => {
      const delta = this.scroll.scrollLeft - this.scrollLeftSeen;
      const resized = this.viewportWidth !== this.scroll.clientWidth;
      this.scrollLeftSeen = this.scroll.scrollLeft;
      if (!resized && delta && Doc.p && !Stage.mode && !Tools.strokeActive && !this.stretching) {
        // The native scrollbar or a touch pan moves time by the same distance as the tracks.
        this.cancelGlide();
        Player.stop();
        this.seekUnit(this.playheadUnit + delta / this.slot, false);
      }
      this.scheduleLayerWindow();
    }, { passive: true });
    // A queued wheel tick must never switch drawings under a new stroke or frame selection.
    document.addEventListener('pointerdown', () => this.cancelGlide(), true);
    document.addEventListener('keydown', () => this.cancelGlide(), true);
    this.sizeObserver = new ResizeObserver(() => {
      this.viewportWidth = this.scroll.clientWidth;
      this.scrollLeftSeen = this.scroll.scrollLeft;
      this.scheduleLayerWindow();
    });
    this.sizeObserver.observe(this.scroll);
    // A finger or the Pencil slides the timeline any way (frames sideways, layers up and down); a slide never picks or
    // moves a frame. Holding a frame or a layer's name first lifts it to move it instead (this.claimed).
    this.slider = UI.dragScroll(this.scroll, { skip: (t) => t.closest('.tl-stretch, .clip, #tl-ruler, input, select, textarea'), claimed: () => this.claimed });
    Bus.on('play', (on) => {
      this.playBtn.innerHTML = ''; this.playBtn.append(icon(on ? 'pause' : 'play'));
      this.playBtn.title = on ? 'Pause (Enter)' : 'Play (Enter)';
      this.playBtn.setAttribute('aria-label', this.playBtn.title);
      this.inner.classList.toggle('playing', on);
    });
    // scrub by dragging on the time ruler
    this.ruler.addEventListener('pointerdown', (e) => {
      if (!Doc.p || e.target.closest('.tl-ruler-head') || e.button !== 0 || !e.isPrimary) return;
      this.ruler.setPointerCapture(e.pointerId);
      Player.stop();
      const go = (ev) => {
        if (ev.pointerId !== e.pointerId || !Doc.p) return;
        const u = (ev.clientX - this.ruler.getBoundingClientRect().left - this.labelWidth()) / this.slot;
        this.seekUnit(u, false);
      };
      go(e);
      const up = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        if (ev.type === 'pointerup') go(ev);
        this.ruler.removeEventListener('pointermove', go);
        this.ruler.removeEventListener('pointerup', up);
        this.ruler.removeEventListener('pointercancel', up);
      };
      this.ruler.addEventListener('pointermove', go);
      this.ruler.addEventListener('pointerup', up);
      this.ruler.addEventListener('pointercancel', up);
    });
    // Wheel through time. Shift-wheel moves between layers.
    $('#timeline').addEventListener('wheel', (e) => {
      if (!Doc.p || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const { deltaMode, deltaX, deltaY } = e;
      const horizontal = Math.abs(deltaX) >= Math.abs(deltaY);
      const delta = horizontal ? deltaX : deltaY;
      e.preventDefault();
      if (e.shiftKey) {
        this.cancelGlide();
        const scale = deltaMode === WheelEvent.DOM_DELTA_PAGE ? this.scroll.clientHeight : deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
        this.scroll.scrollTop += delta * scale;
      } else if (delta && !Stage.mode && !Tools.strokeActive) {
        Player.stop();
        this.scrubWheel(delta, deltaMode, horizontal, e.timeStamp);
      }
    }, { passive: false });
  },

  buildControls() {
    const button = (glyph, title, action, cls = '', label = '') => h('button', {
      class: 'ib ' + cls, title, 'aria-label': title, onclick: action,
    }, icon(glyph), label ? h('span', null, label) : null);
    this.playBtn = button('play', 'Play (Enter)', () => Player.toggle());
    this.playBtn.id = 'btn-play';
    this.prevBtn = button('chevron-left', 'Previous frame', () => { Player.stop(); Doc.go(Doc.fi - 1); });
    this.nextBtn = button('chevron-right', 'Next frame', () => { Player.stop(); Doc.go(Doc.fi + 1); });
    this.frameNumber = document.createTextNode('');
    this.frameTotal = h('small');
    this.counter = h('span', { class: 'counter', title: 'Current frame / total frames' }, this.frameNumber, this.frameTotal);
    this.lenEl = h('span', { class: 'len' });
    this.onionBtn = button('onion', 'Onion skin (O)', () => this.toggleOnion(), 'tl-onion', 'Onion skin');
    this.soundBtn = button('music', 'Audio tracks', () => this.setAudioVisible(!this.audioVisible), 'tl-sound');
    this.fpsBtn = h('button', { class: 'tl-fps', title: 'Frames per second', onclick: e => this.fpsPopover(e.currentTarget) });
    this.moreBtn = button('more', 'Timeline options', e => this.timelineMenu(e.currentTarget), 'tl-options');
    this.ctrl.append(
      h('div', { class: 'tl-summary' },
        button('frames', 'All frames', () => { Player.stop(); FrameViewer.open(); }, 'tl-frames-btn', 'Frames'),
        this.counter, this.lenEl),
      h('div', { class: 'tl-transport' }, this.prevBtn,
        // between the left arrow and Play (Luke, 2026-12-17): take away the biggest bucket splash on this layer, this frame
        button('bucket', 'Clear the biggest bucket fill on this layer (this frame only)', () => { Player.stop(); if (Tools.canDraw()) Fill.clearBiggest(Doc.frame, Doc.layer); }, 'tl-unfill'),
        this.playBtn, this.nextBtn,
        button('plus', 'Add a frame at the end', () => { Player.stop(); Doc.addFrame(Doc.p.frames.length); }, 'tl-add-frame'),
        Selection.flipButton('tl-flip')),
      h('div', { class: 'tl-actions' }, this.fpsBtn, this.onionBtn, this.soundBtn, this.moreBtn),
    );
  },
  timelineMenu(anchor) {
    UI.menu(anchor, [
      { label: 'Frame actions', icon: 'edit', onClick: () => this.frameMenu(anchor, Doc.fi) },
      { label: 'Add frame after current', icon: 'plus', hint: 'N', onClick: () => { Player.stop(); Doc.addFrame(); } },
      { label: 'All frames', icon: 'frames', onClick: () => { Player.stop(); FrameViewer.open(); } },
      '-',
      { label: 'Frame rate', icon: 'clock', hint: Doc.p.fps + ' fps', onClick: () => this.fpsPopover(anchor) },
      { label: 'Loop playback', icon: 'loop', checked: Player.loop, onClick: () => { Player.loop = !Player.loop; } },
      { label: 'Onion skin settings', icon: 'onion', onClick: () => this.onionPopover(anchor) },
      { label: 'Audio options', icon: 'music', onClick: () => this.soundMenu(anchor) },
    ]);
  },
  updateControls() {
    if (!Doc.p) return;
    const p = Doc.p;
    this.onionBtn.classList.toggle('on', p.settings.onion.on);
    this.onionBtn.setAttribute('aria-pressed', String(!!p.settings.onion.on));
    this.soundBtn.classList.toggle('on', this.audioVisible);
    this.soundBtn.setAttribute('aria-expanded', String(this.audioVisible));
    this.soundBtn.setAttribute('aria-controls', 'tl-audio');
    this.fpsBtn.textContent = p.fps + ' fps';
    this.frameTotal.textContent = ' / ' + String(p.frames.length).padStart(2, '0');
    const sec = Doc.duration(), m = Modes.of(p), over = !!(m && m.maxSec && sec > m.maxSec);
    this.lenEl.textContent = sec < 60 ? Number(sec.toFixed(sec < 1 ? 2 : 1)) + ' s' : fmtLength(sec);
    this.lenEl.classList.toggle('over', over);
    this.lenEl.title = 'Animation length' + (m && m.maxSec ? '. ' + m.name + ' limit: ' + fmtLength(m.maxSec) : '');
  },
  toggleOnion() {
    const o = Doc.p.settings.onion;
    o.on = !o.on;
    if (o.on && !o.before && !o.after) o.before = 1;
    Doc.markDirty(); Stage.dirty(); this.updateControls();
    UI.toast(o.on ? 'Onion skin on' : 'Onion skin off', 900);
  },

  /* ---------- timeline layout ---------- */
  labelWidth() { return this.rulerHead?.offsetWidth || 0; },
  columnLeft(px) { return 'calc(var(--tl-label-width) + ' + px + 'px)'; },
  rebuild() {
    const p = Doc.p;
    if (!p) return;
    this.cancelGlide();
    const offset = this.currentFrameId === Doc.frame.id ? this.playheadUnit - this.currentFrameStart : 0;
    const previousLayerId = this.activeRow?.layer.id;
    this.slot = Math.max(52, Math.round(Math.min(86, 43 * p.width / p.height)) + 18);
    const starts = (this.starts = Doc.starts());
    const total = starts[p.frames.length];
    let audioEnd = 0;
    if (this.audioVisible) {
      for (const t of p.audio.tracks) for (const c of t.clips) audioEnd = Math.max(audioEnd, (c.start + c.dur) * p.fps);
    }
    const units = Math.ceil(Math.max(total, audioEnd));
    this.inner.style.width = this.columnLeft(units * this.slot + 16);
    // Leave enough workspace to bring the last drawing up to the pinned layer names.
    this.inner.style.minWidth = 'calc(100% + ' + starts[p.frames.length - 1] * this.slot + 'px)';
    this.inner.classList.toggle('with-audio', this.audioVisible);
    this.drawRuler(units);
    this.buildLayerRows();
    this.renderAudio();
    this.updateControls();
    this.setCurrent(offset);
    this.selectLayerCell(previousLayerId !== Doc.layer.id);
    this.renderLayerWindow();
    this.scrollLeftSeen = this.scroll.scrollLeft;
    this.viewportWidth = this.scroll.clientWidth;
  },
  drawRuler(units) {
    const fps = Doc.p.fps;
    this.ruler.textContent = '';
    const frag = document.createDocumentFragment();
    this.rulerHead = h('div', { class: 'tl-ruler-head' },
      h('button', { class: 'tl-add-layer', title: 'Add a layer above the active layer', 'aria-label': 'Add layer',
        onclick: () => { Player.stop(); Doc.addLayer(); } }, icon('plus'), 'Add layer'));
    frag.append(this.rulerHead);
    this.ruler.style.setProperty('--unit-width', this.slot + 'px');
    const secondsPerLabel = Math.max(1, Math.ceil(units / fps / 512));
    for (let second = 0; second * fps <= units; second += secondsPerLabel) {
      frag.append(h('span', { class: 'tick sec', style: { left: this.columnLeft(second * fps * this.slot) } }, h('b', null, second + 's')));
    }
    // Mega Studio: a camera where the camera has a key
    if (Mega.on()) for (const q of Mega.keyList(Mega.camData())) {
      frag.append(h('span', { class: 'tl-camkey', title: 'Camera key on frame ' + (q.i + 1), style: { left: this.columnLeft(this.starts[q.i] * this.slot + this.slot / 2) } }, icon('camera')));
    }
      if (Mega.on()) MegaMarkers.drawRuler(frag, this);
      this.ruler.append(frag);
  },
  setCurrent(offset = 0) {
    if (!Doc.p) return;
    this.currentFrameId = Doc.frame.id;
    this.currentFrameStart = this.starts[Doc.fi];
    this.frameNumber.data = String(Doc.fi + 1).padStart(2, '0');
    this.prevBtn.disabled = Doc.fi === 0;
    this.nextBtn.disabled = Doc.fi === Doc.p.frames.length - 1;
    if (!this.seeking) {
      this.cancelGlide();
      const u = this.currentFrameStart + clamp(offset, 0, Doc.frame.hold);
      if (offset > 0 && Doc.frameAtUnit(u, this.starts) === Doc.fi) {
        this.movePlayhead(u);
        this.followPlayhead();
      } else {
        this.movePlayhead(this.currentFrameStart);
        // Reveal the selected thumbnail as well as its leading edge.
        const left = this.scroll.scrollLeft, available = this.scroll.clientWidth - this.labelWidth();
        const x = this.playheadUnit * this.slot;
        const visibleWidth = Math.min(Doc.frame.hold * this.slot - 6, Math.max(1, available - 12));
        if (x < left || x + visibleWidth > left + available - 8) this.setViewportLeft(x);
      }
    }
    this.selectLayerCell();
  },
  movePlayhead(u) {
    this.playheadUnit = u;
    this.head.style.transform = 'translateX(' + u * this.slot + 'px)';
  },
  setViewportLeft(left) {
    this.scroll.scrollLeft = left;
    // Ignore the scroll event generated by following the playhead or restoring a saved view.
    this.scrollLeftSeen = this.scroll.scrollLeft;
  },
  followPlayhead() {
    const left = this.scroll.scrollLeft, available = this.scroll.clientWidth - this.labelWidth();
    if (available <= 0) return;
    const x = this.playheadUnit * this.slot, margin = Math.min(10, available / 2);
    if (x < left + margin) this.setViewportLeft(Math.max(0, x - margin));
    else if (x > left + available - margin) this.setViewportLeft(x - available + margin);
  },
  seekUnit(unit, follow = true) {
    if (!Doc.p) return;
    const u = clamp(unit, 0, this.starts[this.starts.length - 1]);
    this.movePlayhead(u);
    const fi = Doc.frameAtUnit(u, this.starts);
    if (fi !== Doc.fi) {
      this.seeking = true;
      try { Doc.go(fi); } finally { this.seeking = false; }
    }
    if (follow) this.followPlayhead();
  },
  cancelGlide() {
    if (this.glideRequest) cancelAnimationFrame(this.glideRequest);
    this.glideRequest = 0;
    this.wheelTravel = this.coastTravel = 0;
    this.lastWheelAt = -Infinity;
    this.wheelDirection = 0;
    this.wheelPace = 0;
  },
  scrubWheel(delta, mode, horizontal, time) {
    const direction = Math.sign(delta);
    if (direction !== this.wheelDirection) this.cancelGlide();
    const gap = time - this.lastWheelAt;
    this.wheelDirection = direction;
    this.lastWheelAt = time;
    // Trackpads already report continuous travel in pixels, including their own momentum.
    if (gap >= 260) this.precisionWheel = mode === WheelEvent.DOM_DELTA_PIXEL && (horizontal || Math.abs(delta) < 32);
    let pixels = delta;
    if (!this.precisionWheel || mode !== WheelEvent.DOM_DELTA_PIXEL) {
      const detentSize = mode === WheelEvent.DOM_DELTA_LINE ? 3 : mode === WheelEvent.DOM_DELTA_PAGE ? 1 : 120;
      const cadence = clamp((260 - gap) / 220, 0, 1);
      this.wheelPace = cadence === 0 ? 0 : this.wheelPace + .3 * (cadence - this.wheelPace);
      pixels = delta / detentSize * (1 + 20 * this.wheelPace);
    }
    this.wheelTravel += pixels;
    if (this.reducedMotion.matches) {
      this.advanceGlide(performance.now());
    } else if (!this.glideRequest) {
      this.glideTime = performance.now();
      this.glideRequest = requestAnimationFrame(this.glideTick);
    }
  },
  advanceGlide(now) {
    if (!Doc.p) { this.cancelGlide(); return; }
    const pending = this.wheelTravel + this.coastTravel;
    if (this.reducedMotion.matches) {
      if (this.glideRequest) cancelAnimationFrame(this.glideRequest);
      this.wheelTravel = this.coastTravel = 0;
    } else {
      const elapsed = Math.max(0, now - this.glideTime);
      this.glideTime = Math.max(now, this.glideTime);
      // Each notch feeds the moving wheel. Friction bleeds off its travel over time.
      // Integrate by elapsed time so both the distance and the stop are refresh-rate independent.
      const step = elapsed * (this.precisionWheel ? .045 : .018);
      const decay = Math.exp(-step);
      this.coastTravel = (this.coastTravel + this.wheelTravel * step) * decay;
      this.wheelTravel *= decay;
      if (Math.abs(this.wheelTravel + this.coastTravel) < .003) this.wheelTravel = this.coastTravel = 0;
    }
    const remaining = this.wheelTravel + this.coastTravel;
    const position = this.playheadUnit + (pending - remaining) / this.slot;
    this.seekUnit(position);
    if (position !== this.playheadUnit) this.wheelTravel = this.coastTravel = 0;
    this.glideRequest = (this.wheelTravel || this.coastTravel) ? requestAnimationFrame(this.glideTick) : 0;
  },
  /* All layers share frame boundaries. Only visible cells get DOM
     buttons, and only a visible drawing allocates a transparent thumbnail canvas. */
  buildLayerRows() {
    this.layersEl.replaceChildren();
    this.activeRow = this.activeCell = null;
    this.visibleRows = new Set();
    this.layerRows = Doc.p.layers.map((layer, li) => {
      let tag = null;
      const select = h('button', { class: 'tl-layer-select', onclick: (e) => {
        if (performance.now() - (this.swallowAt || 0) < 450) return; // the end of a hold or a drag
        Player.stop();
        if (this.pick) { Tween.touchName(layer); return; } // Between: a layer's name picks it too
        Doc.go(Doc.fi, li);
        if (UI.twice('layer:' + layer.id)) LayersPanel.actions(e.currentTarget, layer); // double-tap: its menu (Luke, 2026-12-21)
      } });
      const visibility = h('button', { class: 'tl-layer-visibility', onclick: () => { Doc.layerProp(layer, 'visible', !layer.visible); } });
      const actions = h('button', { class: 'tl-layer-actions', 'aria-haspopup': 'menu', title: 'Tap: layer menu. Hold and drag: move the layer up or down', onclick: e => {
        if (performance.now() - (this.swallowAt || 0) < 450) return; // the end of a hold or a drag
        Player.stop(); Doc.go(Doc.fi, li); LayersPanel.actions(e.currentTarget, layer);
      } }, icon('layers'));
      const element = h('div', { class: 'tl-layer-row' + (layer.parent ? ' tl-in-group' : '') + (layer.kind === 'group' ? ' tl-group' : ''), dataset: { layerId: layer.id }, role: 'group' },
        h('div', { class: 'tl-layer-head' }, layer.kind === 'group' ? h('button', { class: 'tl-group-toggle', title: layer.open ? 'Close the group' : 'Open the group',
          'aria-expanded': String(!!layer.open), onclick: () => { Player.stop(); Doc.toggleGroup(layer); } }, icon(layer.open ? 'chevron-down' : 'chevron-right')) : null,
          layer.parent ? (tag = h('button', { class: 'tl-group-tag', onclick: () => { Player.stop(); const g = Doc.tagOf(layer); if (g) Doc.toggleGroup(g, false); } })) : null,
          actions, select, visibility));
      if (tag) { const menu = () => { const g = Doc.tagOf(layer); if (g) LayersPanel.actions(tag, g); }; UI.hold(tag, menu); tag.addEventListener('contextmenu', (e) => { e.preventDefault(); menu(); }); }
      const row = { layer, li, element, select, visibility, actions, tag, cells: new Map() };
      const depth = Doc.ancestors(layer).filter((a) => !Doc.headless(a)).length;
      if (depth) select.style.paddingLeft = 8 + Math.min(depth, 4) * 14 + 'px';
      this.syncLayerHead(row);
      this.layerDrag(row);
      this.layerDrag(row, actions); // hold the layer button and drag to move the layer too (Luke, 2026-12-13)
      return row;
    });
    this.layersEl.append(...this.layerRows.map(row => row.element).reverse());
  },
  /* Opening or closing a group must not make the timeline taller or shorter (that squeezes the drawing):
     keep the height it has now; the rows scroll. Cleared when layers are added or removed. */
  /* The bar on the timeline's top edge: drag it up for a taller timeline, down for a bigger drawing area.
     The height is remembered (Prefs.d.timelineHeight); double-click or double-tap goes back to the normal size. */
  buildResizer() {
    const bar = h('div', { class: 'tl-resize', title: 'Drag to make the timeline taller or shorter (double-click: normal size)', role: 'separator', 'aria-orientation': 'horizontal' }, h('i'));
    $('#timeline').prepend(bar);
    this.applyHeight();
    bar.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      bar.classList.add('on');
      const y0 = e.clientY, h0 = this.scroll.offsetHeight;
      const move = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        Prefs.d.timelineHeight = Math.round(clamp(h0 - (ev.clientY - y0), 60, Math.max(120, innerHeight - 260)));
        this.applyHeight();
      };
      const up = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        bar.classList.remove('on');
        bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up);
        Prefs.save();
      };
      bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
    });
    bar.addEventListener('dblclick', () => { delete Prefs.d.timelineHeight; Prefs.save(); this.applyHeight(); });
    addEventListener('resize', () => this.applyHeight());
  },
  applyHeight() {
    const want = Prefs.d.timelineHeight;
    if (want) { const v = Math.round(clamp(want, 60, Math.max(120, innerHeight - 260))) + 'px'; this.scroll.style.height = v; this.scroll.style.maxHeight = v; }
    else { this.scroll.style.height = ''; this.scroll.style.maxHeight = ''; }
    this.scheduleLayerWindow();
  },
  /* After a quick up/down drag on the frames: keep sliding and slow down smoothly (v in px per ms). */
  slideLayers(v) {
    cancelAnimationFrame(this.slideRaf);
    if (Math.abs(v) < 0.05) return;
    let last = performance.now();
    const stop = () => { cancelAnimationFrame(this.slideRaf); document.removeEventListener('pointerdown', stop, true); };
    document.addEventListener('pointerdown', stop, true); // touching anything stops the slide
    const step = (now) => {
      const dt = Math.min(32, now - last);
      last = now;
      const before = this.scroll.scrollTop;
      this.scroll.scrollTop += v * dt;
      v *= Math.pow(0.995, dt); // friction
      this.scheduleLayerWindow();
      if (Math.abs(v) < 0.02 || this.scroll.scrollTop === before) { stop(); return; }
      this.slideRaf = requestAnimationFrame(step);
    };
    this.slideRaf = requestAnimationFrame(step);
  },
  /* Move a layer by dragging its name or its layer button up or down. The layer follows the finger and the other layers
     slide out of its way, so the gap shows where it lands (Luke, 2026-12-14: "smooth, no glitching"); a label says what
     it will be part of. An open group brings its layers along. Over the middle of a closed group the gap closes and the
     group lights up: let go there to put the layer inside it. On letting go the layer glides into the gap.
     - Mouse: just drag. The layer button: a finger or the Pencil drags at once too (it never scrolls; a tap opens the menu).
     - The name with a finger or the Pencil: hold it a moment first (a quick swipe scrolls the layers), unless the layers
       all fit (nothing to scroll); holding without moving opens the menu.
     On the iPad, Safari kept stopping the pointer-event drag (Luke, 2026-12-14: "still does not work on iPad"), so there
     fingers and the Pencil go through Safari's own touch events, which keep coming to the touched element whatever else
     happens. Timeline.touchPath forces that path (tests). */
  layerDrag(row, el = row.select) {
    const button = el === row.actions;
    const ios = () => this.ios();
    el.addEventListener('touchmove', (ev) => { if (this.armedLayer === row && ev.cancelable) ev.preventDefault(); }, { passive: false });
    // One drag from y0. Returns { move(y, ev), end(ok) }.
    const begin = (y0, touch) => {
      if (this.settling) return { started: () => false, move() {}, end() {} }; // the last one is still gliding into place
      const l = row.layer, sc = this.scroll;
      const fits = sc.scrollHeight <= sc.clientHeight + 1;
      let armed = !touch || fits || button, held = false, dragging = false, drop = null, label = null, over = false;
      let lastY = y0, raf = 0, block = [], others = [], B = 0, natTop = 0, s0 = 0, i0 = 0;
      const nat = new Map(); // row → { top, h, c }: where it sits (content pixels), and where it sits with the dragged rows taken out
      if (touch && armed) { this.claimed = true; this.armedLayer = row; } // armed at once: nothing may scroll from here
      const timer = armed ? 0 : setTimeout(() => {
        armed = held = true; this.armedLayer = row; this.claimed = true; row.element.classList.add('armed');
        try { navigator.vibrate && navigator.vibrate(8); } catch (_) {}
      }, 280);
      const isClosed = (x) => x.kind === 'group' && !x.open;
      const depthOf = (id) => { const g = id && Doc.p.layers.find((x) => x.id === id); return g ? Doc.depth(g) + 1 : 0; };
      const lift = () => {
        const rows = this.layerRows.filter((r) => !r.folded).reverse(); // top first
        block = rows.filter((r) => r === row || Doc.isUnder(r.layer, l)); // an open group brings its layers along
        others = rows.filter((r) => !block.includes(r));
        s0 = sc.scrollTop;
        for (const r of rows) { r.element.style.transform = ''; const b = r.element.getBoundingClientRect(); nat.set(r, { top: b.top + s0, h: b.height }); }
        natTop = nat.get(row).top;
        B = block.reduce((s, r) => s + nat.get(r).h, 0);
        for (const r of others) { const n = nat.get(r); n.c = n.top > natTop ? n.top - B : n.top; }
        i0 = others.filter((r) => nat.get(r).top < natTop).length;
        block.forEach((r) => { r.element.classList.add(r === row ? 'lifted' : 'carried'); r.element.style.transition = 'none'; });
        others.forEach((r) => { r.element.style.transition = 'transform .16s ease'; });
        label = h('span', { class: 'tl-drop-label' }); row.element.querySelector('.tl-layer-head').append(label);
      };
      const place = () => {
        const dy = lastY - y0 + (sc.scrollTop - s0), p = natTop + dy;
        for (const r of block) r.element.style.transform = `translateY(${dy}px)`;
        // over the middle of a closed group: into it (the gap closes)
        const into = others.find((r) => isClosed(r.layer) && Math.abs(p - nat.get(r).c) < nat.get(r).h * 0.3) || null;
        // the rows the dragged one has passed half-way go to its other side
        const k = others.filter((r) => { const n = nat.get(r); return p > n.c + (isClosed(r.layer) ? 0 : n.h / 2); }).length;
        others.forEach((r, i) => {
          const n = nat.get(r), d = n.c + (!into && i >= k ? B : 0) - n.top, v = d ? `translateY(${d}px)` : '';
          if (r.element.style.transform !== v) r.element.style.transform = v;
          r.element.classList.toggle('drop-into', r === into);
        });
        row.element.classList.toggle('going-in', !!into); // see-through, so the lit-up group shows under it
        if (into) drop = { into: into.layer, row: into };
        else {
          const above = others[k - 1] ? others[k - 1].layer : null, below = others[k] ? others[k].layer : null;
          const pb = below ? below.parent || null : null, po = above ? above.parent || null : null;
          const parentId = above && above.kind === 'group' && above.open && pb === above.id ? above.id // right under an open group's name: at its top
            : pb === po ? pb : depthOf(pb) < depthOf(po) ? pb : po; // at a group's edge: outside it
          drop = { k, below, over: above, parentId, same: k === i0 && parentId === (l.parent || null) };
        }
        const g = drop.into || (drop.parentId && Doc.p.layers.find((x) => x.id === drop.parentId));
        label.textContent = g ? 'In ' + g.name : 'On its own';
        label.classList.toggle('alone', !g);
      };
      const edge = () => { // held near the top or bottom: the layers scroll along
        if (!dragging) return;
        const b = sc.getBoundingClientRect(), d = lastY < b.top + 40 ? -6 : lastY > b.bottom - 20 ? 6 : 0;
        if (d) { const was = sc.scrollTop; sc.scrollTop += d; if (sc.scrollTop !== was) { this.scheduleLayerWindow(); place(); } }
        raf = requestAnimationFrame(edge);
      };
      const quit = () => { over = true; clearTimeout(timer); this.armedLayer = null; if (touch) this.claimed = false; row.element.classList.remove('armed'); };
      return {
        started: () => dragging,
        move: (y, ev) => {
          if (over) return;
          if (!armed) { if (Math.abs(y - y0) > 8) quit(); return; }
          lastY = y;
          if (!dragging) {
            if (Math.abs(y - y0) < (held ? 2 : 6)) { if (touch && ev.cancelable) ev.preventDefault(); return; }
            dragging = true; Player.stop();
            row.element.classList.remove('armed');
            lift();
            raf = requestAnimationFrame(edge);
          }
          if (ev.cancelable) ev.preventDefault();
          place();
        },
        end: (ok) => {
          if (over) return;
          quit(); cancelAnimationFrame(raf);
          if (held || dragging) this.swallowAt = performance.now();
          if (!dragging) {
            if (held && ok) { Player.stop(); Doc.go(Doc.fi, Doc.p.layers.indexOf(l)); LayersPanel.actions(row.actions, l); }
            return;
          }
          label && label.remove();
          const go = ok && drop && !drop.same, all = [...block, ...others];
          // glide into the gap (or back home), then make the move: the rows are then already where the move puts them
          let to = 0;
          if (go && drop.into) to = nat.get(drop.row).c - natTop;
          else if (go) { const n = others[drop.k] ? nat.get(others[drop.k]) : null, last = others[others.length - 1]; to = (n ? n.c : last ? nat.get(last).c + nat.get(last).h : natTop) - natTop; }
          if (!go) others.forEach((r) => { r.element.style.transform = ''; r.element.classList.remove('drop-into'); });
          for (const r of block) { r.element.style.transition = 'transform .14s ease'; r.element.style.transform = to ? `translateY(${to}px)` : ''; }
          this.settling = true;
          setTimeout(() => {
            this.settling = false;
            for (const r of all) { r.element.style.transition = 'none'; r.element.style.transform = ''; r.element.classList.remove('lifted', 'carried', 'drop-into', 'going-in'); }
            void sc.offsetHeight;
            for (const r of all) r.element.style.transition = '';
            if (!go || !Doc.p) return;
            if (drop.into) Doc.placeLayer(l, drop.into.id, null);
            else if (drop.below) Doc.placeLayer(l, drop.parentId, drop.below);
            else if (drop.over) Doc.placeLayer(l, drop.parentId, null, drop.over);
          }, 150);
        },
      };
    };
    // the mouse (and, off the iPad, fingers and pens): pointer events
    el.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || Player.playing || !Doc.p) return;
      if (e.pointerType !== 'mouse' && ios()) return; // the iPad: the touch events below
      const d = begin(e.clientY, e.pointerType !== 'mouse');
      const move = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        d.move(ev.clientY, ev);
        if (d.started() && !el.hasPointerCapture?.(e.pointerId)) { try { el.setPointerCapture(e.pointerId); } catch (_) {} }
      };
      const up = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', up);
        d.end(ev.type === 'pointerup');
      };
      document.addEventListener('pointermove', move, { passive: false }); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', up);
    });
    // the iPad: a finger or the Pencil
    el.addEventListener('touchstart', (e) => {
      if (!ios() || Player.playing || !Doc.p || e.touches.length > 1) return;
      const t = e.changedTouches[0], id = t.identifier, d = begin(t.clientY, true);
      const mine = (ev) => [...ev.changedTouches].find((x) => x.identifier === id);
      const move = (ev) => { const x = mine(ev); if (x) d.move(x.clientY, ev); };
      const end = (ev) => {
        const x = mine(ev);
        if (!x) return;
        el.removeEventListener('touchmove', move); el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', end);
        d.end(ev.type === 'touchend');
      };
      el.addEventListener('touchmove', move, { passive: false }); el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
    }, { passive: true });
  },
  /* Redraw the layer cards' pictures (the current frame), a moment after drawing or moving frames. */
  cardsSoon() {
    clearTimeout(this.cardsT);
    this.cardsT = setTimeout(() => { if (Doc.p && this.layerRows && !Player.playing) for (const r of this.layerRows) if (r.thumb && !r.folded) LayerCards.draw(r.thumb, r.layer); }, 120);
  },
  keepHeight() { /* the timeline's height is capped at three layer rows in CSS (rigger.css), so nothing to do */ },
  syncLayerHead(row) {
    const { layer, select, visibility, actions, element } = row;
    // rows inside a closed group are folded away (like in the Layers panel)
    // an open group has no row of its own: its layers show its name tag instead
    row.folded = Doc.isFolded(layer) || Doc.headless(layer);
    if (row.tag) {
      const g = Doc.tagOf(layer);
      row.tag.classList.toggle('hidden', !g);
      if (g) { row.tag.replaceChildren(h('span', null, g.name)); row.tag.title = `In "${g.name}". Tap to close it into one layer (hold for its menu).`; }
    }
    const tg = element.querySelector('.tl-group-toggle');
    if (tg) { tg.replaceChildren(icon(layer.open ? 'chevron-down' : 'chevron-right')); tg.title = layer.open ? 'Close the group' : 'Open the group'; tg.setAttribute('aria-expanded', String(!!layer.open)); }
    element.classList.toggle('hidden', row.folded);
    element.setAttribute('aria-label', layer.name);
    element.classList.toggle('is-hidden', !layer.visible);
    select.setAttribute('aria-label', 'Select layer ' + layer.name);
    select.setAttribute('aria-pressed', String(Doc.layer === layer || (layer.kind === 'group' && !layer.open && Doc.isUnder(Doc.layer, layer))));
    select.title = layer.name + (layer.locked ? ' (locked)' : '');
    // a card like FlipaClip's: the layer's drawing on this frame, with its name on it
    row.thumb = row.thumb || h('canvas', { class: 'tl-card-pic', 'aria-hidden': 'true' });
    select.replaceChildren(row.thumb, h('span', { class: 'tl-layer-name' }, ...(layer.kind === 'group' ? [icon(layer.rig ? 'figure' : 'folder')] : []), layer.name, ...(layer.locked ? [icon('lock')] : [])));
    LayerCards.draw(row.thumb, layer);
    visibility.replaceChildren(icon(layer.visible ? 'eye' : 'eye-off'));
    visibility.title = (layer.visible ? 'Hide ' : 'Show ') + layer.name;
    visibility.setAttribute('aria-label', visibility.title);
    visibility.setAttribute('aria-pressed', String(layer.visible));
    actions.title = 'Layer actions for ' + layer.name;
    actions.setAttribute('aria-label', actions.title);
  },
  /* The row you are on: a layer inside a closed group is shown (and picked) as that group's row. */
  curRow() {
    if (!this.layerRows || !Doc.p) return null;
    const g = Doc.closedRowOf(Doc.layer);
    return this.layerRows[g ? Doc.p.layers.indexOf(g) : Doc.li] || null;
  },
  selectLayerCell(reveal = false) {
    const row = this.curRow();
    if (!row) return;
    if (this.activeRow !== row) {
      if (this.activeRow) {
        this.activeRow.element.classList.remove('active');
        this.activeRow.select.setAttribute('aria-pressed', 'false');
      }
      this.activeRow = row;
      row.element.classList.add('active');
      row.select.setAttribute('aria-pressed', 'true');
    }
    const cell = row.cells.get(Doc.fi)?.button;
    if (this.activeCell !== cell) {
      if (this.activeCell) {
        this.activeCell.classList.remove('active');
        this.activeCell.setAttribute('aria-pressed', 'false');
      }
      this.activeCell = cell;
      if (cell) { cell.classList.add('active'); cell.setAttribute('aria-pressed', 'true'); }
    }
    this.placeStretch();
    if (reveal && !Player.playing) {
      const rowTop = row.element.getBoundingClientRect().top;
      const bounds = this.scroll.getBoundingClientRect();
      if (rowTop < bounds.top) this.scroll.scrollTop += rowTop - bounds.top;
      else if (rowTop + row.element.offsetHeight > bounds.bottom) this.scroll.scrollTop += rowTop + row.element.offsetHeight - bounds.bottom;
      this.scheduleLayerWindow();
    }
  },
  scheduleLayerWindow() {
    if (this.layerRequest) return;
    this.layerRequest = requestAnimationFrame(() => {
      this.layerRequest = 0;
      this.renderLayerWindow();
    });
  },
  renderLayerWindow() {
    if (!Doc.p || !this.layerRows?.length || !this.scroll.clientWidth) return;
    const available = Math.max(1, this.scroll.clientWidth - this.labelWidth());
    const from = Doc.frameAtUnit(Math.max(0, this.scroll.scrollLeft / this.slot - 1), this.starts);
    const to = Doc.frameAtUnit((this.scroll.scrollLeft + available) / this.slot + 1, this.starts);
    // the rows on show, top first (rows in closed groups are folded away)
    const shown = this.layerRows.filter((r) => !r.folded).reverse();
    if (!shown.length) return;
    const rowHeight = shown[0].element.offsetHeight;
    if (!rowHeight) return;
    const layersY = this.layersEl.getBoundingClientRect().top - this.scroll.getBoundingClientRect().top;
    const firstRow = Math.max(0, Math.floor(-layersY / rowHeight) - 1);
    const lastRow = Math.min(shown.length - 1, Math.ceil((this.scroll.clientHeight - layersY) / rowHeight));
    const visible = new Set();
    for (let y = firstRow; y <= lastRow; y++) {
      const row = shown[y], li = row.li;
      visible.add(row);
      for (const [i, view] of row.cells) {
        if (i < from || i > to) { view.button.remove(); row.cells.delete(i); }
      }
      for (let fi = from; fi <= to; fi++) this.renderLayerCell(row, fi, li);
    }
    for (const row of this.visibleRows) if (!visible.has(row)) {
      for (const view of row.cells.values()) view.button.remove();
      row.cells.clear();
    }
    this.visibleRows = visible;
    this.selectLayerCell();
  },
  renderLayerCell(row, fi, li) {
    const frames = Doc.p.frames, frame = frames[fi], lid = row.layer.id, drawing = frame.cells[lid];
    // A drawing stretched over several frames draws as one joined-up block (a closed group: all its drawings held).
    const grp = Doc.plainGroup(row.layer), held = grp && Doc.layersOf(row.layer).some((l) => frame.cells[l.id]);
    const joinL = grp ? held && fi > 0 && Doc.sameOn(frames[fi - 1], frame, row.layer) : !!drawing && fi > 0 && frames[fi - 1].cells[lid] === drawing;
    const joinR = grp ? held && fi < frames.length - 1 && Doc.sameOn(frames[fi + 1], frame, row.layer) : !!drawing && fi < frames.length - 1 && frames[fi + 1].cells[lid] === drawing;
    let view = row.cells.get(fi);
    if (!view) {
      const button = h('button', { class: 'tl-layer-cell', dataset: { frame: fi, frameNumber: fi + 1 }, 'aria-pressed': 'false' });
      this.cellEvents(button, fi, li);
      row.element.append(button);
      view = { button };
      row.cells.set(fi, view);
    }
    const left = this.starts[fi] * this.slot - (joinL ? 6 : 0), width = frame.hold * this.slot - (joinL ? 0 : 6);
    const place = left + ':' + width;
    if (view.place !== place) {
      view.place = place;
      Object.assign(view.button.style, { left: this.columnLeft(left), width: width + 'px' });
    }
    view.button.classList.toggle('join-l', joinL);
    view.button.classList.toggle('join-r', joinR);
    view.button.classList.toggle('tw-on', Tween.isOn(row.layer, fi)); // Between: picked by touch
    // Mega Studio: a ◆ where this row has a move key
    view.button.classList.toggle('mg-key', Mega.on() && !!(Mega.keyAt(row.layer.peg, fi) || Mega.keyAt(row.layer.deform, fi)));
    view.button.classList.toggle('gone', Doc.isGone(fi, row.layer)); // deleted: a blank place in the row
    if (row.layer.rig) { this.renderRigCell(row, fi, view); return; }
    if (row.layer.kind === 'group') { this.renderGroupCell(row, fi, view); return; }
    const hasDrawing = !!drawing?.canvas;
    const run = joinL || joinR ? Doc.runOf(fi, row.layer) : null;
    const info = row.layer.name + ', frame ' + (fi + 1) + (hasDrawing || run ? '' : ', empty') + (frame.hold > 1 ? ', held for ' + frame.hold + ' frames' : '')
      + (run ? ', same drawing as frames ' + (run.start + 1) + ' to ' + (run.end + 1) : '');
    if (view.button.title !== info) {
      view.button.title = info;
      view.button.setAttribute('aria-label', info);
    }
    const key = joinL ? 'held:' + drawing.id + ':' + drawing.version : hasDrawing ? drawing.id + ':' + drawing.version + ':' + row.layer.opacity : 'empty';
    if (view.key === key) return;
    view.key = key;
    view.button.classList.toggle('has-drawing', hasDrawing || joinL || joinR);
    if (joinL) {
      // the same drawing is still showing here: a faint picture of it under the line
      view.canvas = null;
      const scale = Math.min(76 / Doc.p.width, 32 / Doc.p.height), w = Math.max(1, Math.round(Doc.p.width * scale)), hPx = Math.max(1, Math.round(Doc.p.height * scale));
      const dpr = Math.min(2, window.devicePixelRatio || 1), ghost = h('canvas', { class: 'tl-held-ghost checker', 'aria-hidden': 'true', width: Math.round(w * dpr), height: Math.round(hPx * dpr), style: { width: w + 'px', height: hPx + 'px' } });
      const g = ghost.getContext('2d');
      g.setTransform(ghost.width / Doc.p.width, 0, 0, ghost.height / Doc.p.height, 0, 0);
      Render.drawCell(g, drawing);
      view.button.replaceChildren(ghost, h('span', { class: 'tl-held-line', 'aria-hidden': 'true' }));
      return;
    }
    if (!hasDrawing) {
      view.canvas = null;
      view.button.replaceChildren(h('span', { class: 'tl-empty-mark', 'aria-hidden': 'true' }));
      return;
    }
    if (!view.canvas) {
      const scale = Math.min(76 / Doc.p.width, 32 / Doc.p.height);
      const w = Math.max(1, Math.round(Doc.p.width * scale)), hPx = Math.max(1, Math.round(Doc.p.height * scale));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      view.canvas = h('canvas', { class: 'checker', 'aria-hidden': 'true', width: Math.round(w * dpr), height: Math.round(hPx * dpr), style: { width: w + 'px', height: hPx + 'px' } });
      view.button.replaceChildren(view.canvas);
    }
    const c = view.canvas, ctx = c.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.setTransform(c.width / Doc.p.width, 0, 0, c.height / Doc.p.height, 0, 0);
    ctx.globalAlpha = row.layer.opacity;
    Render.drawCell(ctx, drawing);
  },
  /* A closed group: everything inside it, put together. */
  renderGroupCell(row, fi, view) {
    const g = row.layer, frame = Doc.p.frames[fi], parts = Doc.partsOf(g).filter((l) => l.visible);
    const cells = parts.map((l) => Doc.shownCell(frame, l)).filter((c) => c && c.canvas);
    const info = g.name + ', frame ' + (fi + 1) + (cells.length ? '' : ', empty');
    if (view.button.title !== info) { view.button.title = info; view.button.setAttribute('aria-label', info); }
    const key = 'group:' + g.visible + g.opacity + ':' + parts.map((l) => l.id + l.opacity).join() + ':' + cells.map((c) => c.id + ':' + c.version).join();
    if (view.key === key) return;
    view.key = key;
    view.button.classList.toggle('has-drawing', cells.length > 0);
    if (!cells.length) { view.canvas = null; view.button.replaceChildren(h('span', { class: 'tl-empty-mark', 'aria-hidden': 'true' })); return; }
    if (!view.canvas) {
      const scale = Math.min(76 / Doc.p.width, 32 / Doc.p.height);
      const w = Math.max(1, Math.round(Doc.p.width * scale)), hPx = Math.max(1, Math.round(Doc.p.height * scale));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      view.canvas = h('canvas', { class: 'checker', 'aria-hidden': 'true', width: Math.round(w * dpr), height: Math.round(hPx * dpr), style: { width: w + 'px', height: hPx + 'px' } });
      view.button.replaceChildren(view.canvas);
    }
    const c = view.canvas, ctx = c.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.setTransform(c.width / Doc.p.width, 0, 0, c.height / Doc.p.height, 0, 0);
    Render.drawLayers(ctx, frame, null, g);
  },
  /* A character layer: a diamond on key poses, a line where the frames are filled in. */
  renderRigCell(row, fi, view) {
    const rig = row.layer.rig, frame = Doc.p.frames[fi], isKey = !!rig.keys[frame.id], list = Rig.sorted(rig);
    const tween = !isKey && list.length > 1 && fi > list[0].i && fi < list[list.length - 1].i;
    const info = row.layer.name + ', frame ' + (fi + 1) + (isKey ? ', key pose' : tween ? ', filled in automatically' : '');
    if (view.button.title !== info) { view.button.title = info; view.button.setAttribute('aria-label', info); }
    const key = 'rig:' + (isKey ? 'k' : tween ? 't' : '-');
    if (view.key === key) return;
    view.key = key;
    view.canvas = null;
    view.button.classList.toggle('has-drawing', isKey || tween);
    view.button.classList.toggle('rig-cell', true);
    view.button.replaceChildren(isKey ? h('span', { class: 'tl-key', 'aria-hidden': 'true' }) : tween ? h('span', { class: 'tl-held-line', 'aria-hidden': 'true' }) : h('span', { class: 'tl-empty-mark', 'aria-hidden': 'true' }));
  },
  /* The grip on the right edge of the selected drawing. Drag it to make the drawing last longer or shorter. */
  placeStretch() {
    if (!this.stretchEl) {
      this.stretchEl = h('span', { class: 'tl-stretch', title: 'Drag to make this drawing last longer or shorter', 'aria-hidden': 'true' });
      this.stretchEl.addEventListener('pointerdown', e => this.startStretch(e));
      this.stretchEl.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); });
      this.stretchEl.addEventListener('contextmenu', e => e.stopPropagation());
    }
    if (this.stretching) return;
    const row = this.curRow();
    const view = row && row.cells.get(Doc.runOf(Doc.fi, row.layer).end);
    if (!view || Player.playing || row.layer.rig) { this.stretchEl.remove(); return; }
    if (this.stretchEl.parentNode !== view.button) view.button.append(this.stretchEl);
  },
  startStretch(e) {
    if (e.button !== 0 || !e.isPrimary || !Doc.p) return;
    e.preventDefault(); e.stopPropagation();
    Player.stop();
    const row = this.curRow(), layer = row.layer;
    if (layer.locked) { UI.toast(`"${layer.name}" is locked. Unlock it to change it.`); return; }
    const fi = Doc.fi, run = Doc.runOf(fi, layer), s = this.starts, n = Doc.p.frames.length;
    const endUnit = j => j < n ? s[j + 1] : s[n] + (j - n + 1);
    const frameAt = u => u >= s[n] ? n - 1 + Math.ceil(u - s[n] + 1e-9) : Doc.frameAtUnit(u, s);
    const ghost = h('div', { class: 'tl-stretch-ghost' }, h('b'));
    row.element.append(ghost);
    this.stretching = true;
    let last = run.end, x = e.clientX, raf = 0, moved = e.pointerType === 'mouse';
    const at = performance.now(), slop = e.pointerType === 'pen' ? UI.PEN_SLOP : 8;
    const update = () => {
      const u = (x - this.layersEl.getBoundingClientRect().left - this.labelWidth()) / this.slot;
      last = Math.max(run.start, Math.min(run.start + 2000, frameAt(Math.max(0, u))));
      const from = s[run.start] * this.slot, to = endUnit(last) * this.slot - 6;
      Object.assign(ghost.style, { left: this.columnLeft(from), width: Math.max(12, to - from) + 'px' });
      ghost.firstChild.textContent = (last - run.start + 1) + (last - run.start ? ' frames' : ' frame');
      // Give the strip room to grow past the last frame.
      this.inner.style.width = this.columnLeft(Math.max(s[n], endUnit(last)) * this.slot + 3 * this.slot);
    };
    const tick = () => {
      // Scroll while the pointer rests near either edge of the strip.
      const r = this.scroll.getBoundingClientRect(), edge = 48;
      const left = r.left + this.labelWidth();
      const speed = x > r.right - edge ? (x - (r.right - edge)) / 2 : x < left + edge ? -(left + edge - x) / 2 : 0;
      if (speed && moved) { this.scroll.scrollLeft += speed; this.scrollLeftSeen = this.scroll.scrollLeft; update(); }
      raf = requestAnimationFrame(tick);
    };
    const move = ev => { if (ev.pointerId === e.pointerId && (moved = moved || Math.abs(ev.clientX - e.clientX) >= slop)) { x = ev.clientX; update(); } };
    const end = ev => {
      if (ev.pointerId !== e.pointerId) return;
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      ghost.remove();
      this.stretching = false;
      if (ev.type === 'pointerup' && last !== run.end) {
        const before = Doc.p.frames.length;
        Doc.stretchCell(fi, layer, last);
        const added = Doc.p.frames.length - before;
        UI.toast(last > run.start ? `${layer.name}: the drawing from frame ${run.start + 1} now shows on frames ${run.start + 1}–${last + 1}${added > 0 ? ` (${added} new frame${added > 1 ? 's' : ''} added)` : ''}. Undo puts it back.`
          : `${layer.name}: the drawing now shows on frame ${run.start + 1} only.`, 5000);
      } else {
        this.rebuild();
        // held on the grip without moving it: the frame's menu, like anywhere else on the frame
        if (!moved && performance.now() - at >= 400) setTimeout(() => {
          const b = Doc.p && this.curRow()?.cells.get(fi)?.button;
          if (b && b.isConnected) this.frameMenu(b, fi, Doc.li);
        }, 60);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    update();
    raf = requestAnimationFrame(tick);
  },
  async stretchPrompt(i, layer) {
    const run = Doc.runOf(i, layer);
    const value = await UI.prompt(`How many frames should this drawing on "${layer.name}" last?`, String(run.end - run.start + 1), 'Apply');
    const count = Math.round(+value);
    if (!value || !Number.isFinite(count) || count < 1) return;
    Doc.stretchCell(i, layer, run.start + Math.min(count, 2001) - 1);
  },
  indexAtX(x) {
    const u = x / this.slot, s = this.starts;
    let best = 0;
    for (let k = 0; k < s.length; k++) if (Math.abs(s[k] - u) < Math.abs(s[best] - u)) best = k;
    return best;
  },
  /* Tap to select a drawing.
     Finger or Apple Pencil: a slide scrolls the timeline (UI.dragScroll on #tl-scroll), never picks or moves the frame;
     touch and hold lifts the frame: drag it to move it, or let go for its menu.
     Mouse: drag sideways to move the frame, up or down to scroll the layers; right-click for the menu. */
  /* On the iPad fingers and the Pencil are followed with Safari's touch events (it cancels their pointer events). */
  ios() { return this.touchPath != null ? this.touchPath : /iPad|iPhone|iPod/.test(navigator.platform) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); },
  cellEvents(cell, i, li) {
    let start = null, dropEl = null, dropAt = i, longPress, suppressClick = false, heldAt = -Infinity;
    const cleanup = () => {
      clearTimeout(longPress);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      if (start && start.lifted) this.claimed = false;
      start = null;
      if (dropEl) dropEl.remove();
      dropEl = null;
      cell.classList.remove('drag', 'lifted');
    };
    const press = e => {
      if (e.pointerType === 'pen') UI.penAt = performance.now();
      else if (e.pointerType === 'touch' && performance.now() - UI.penAt < 700) { suppressClick = true; return; } // the resting hand
      cleanup();
      suppressClick = false;
      start = { x: e.clientX, y: e.clientY, id: e.pointerId, top: this.scroll.scrollTop, mode: null, mouse: e.pointerType === 'mouse', slop: e.pointerType === 'pen' ? UI.PEN_SLOP : 8, lifted: false, at: performance.now(), pen: e.pointerType === 'pen' };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', release);
      window.addEventListener('pointercancel', cancel);
      window.addEventListener('blur', cancel);
      if (!start.mouse) {
        longPress = setTimeout(() => {
          if (!start || this.slider.sliding()) return;
          start.lifted = true; this.claimed = true; suppressClick = true; heldAt = performance.now();
          cell.classList.add('lifted');
          try { navigator.vibrate && navigator.vibrate(8); } catch (_) {}
        }, 400);
      }
    };
    cell.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !e.isPrimary || (e.pointerType !== 'mouse' && this.ios())) return;
      press(e);
    });
    cell.addEventListener('touchstart', ev => {
      if (!this.ios() || start || ev.target.closest('.tl-stretch')) return; // the grip has its own hold
      const t = ev.changedTouches[0], id = t.identifier;
      const like = (x, e, type) => ({ type, clientX: x.clientX, clientY: x.clientY, pointerId: 'touch' + id, pointerType: x.touchType === 'stylus' ? 'pen' : 'touch', cancelable: e.cancelable, preventDefault: () => e.preventDefault() });
      const mine = e => [...e.changedTouches].find(x => x.identifier === id);
      const tm = e => { const x = mine(e); if (!x) return; if (start && start.lifted && e.cancelable) e.preventDefault(); move(like(x, e, 'pointermove')); };
      const te = e => {
        const x = mine(e);
        if (!x) return;
        cell.removeEventListener('touchmove', tm); cell.removeEventListener('touchend', te); cell.removeEventListener('touchcancel', te);
        if (start && start.lifted && e.cancelable) e.preventDefault(); // no click after a hold
        if (e.type === 'touchend') release(like(x, e, 'pointerup')); else cancel(like(x, e, 'pointercancel'));
      };
      cell.addEventListener('touchmove', tm, { passive: false }); cell.addEventListener('touchend', te); cell.addEventListener('touchcancel', te);
      press(like(t, ev, 'pointerdown'));
    }, { passive: true });
    const move = e => {
      if (!start || e.pointerId !== start.id) return;
      const far = Math.hypot(e.clientX - start.x, e.clientY - start.y);
      if (!start.mouse && !start.lifted) { // a slide: the timeline scrolls (UI.dragScroll)
        if (far >= start.slop) { clearTimeout(longPress); suppressClick = true; }
        return;
      }
      // held: it takes a real move to drag the frame, a trembling Pencil tip still gets the menu
      if (far < (start.lifted ? 16 : 8) && !dropEl && !start.mode) return;
      clearTimeout(longPress);
      suppressClick = true; // a drag never picks the frame or layer it started on
      if (!start.mode) start.mode = start.mouse && Math.abs(e.clientY - start.y) > Math.abs(e.clientX - start.x) ? 'scroll' : 'frame';
      if (start.mode === 'scroll') {
        // remember how fast it is moving, for the glide after letting go
        const now = performance.now(), dt = now - (start.t || now);
        if (dt > 0) start.v = 0.75 * ((start.ly - e.clientY) / dt) + 0.25 * (start.v || 0);
        start.t = now; start.ly = e.clientY;
        this.scroll.scrollTop = start.top - (e.clientY - start.y); this.scheduleLayerWindow(); return;
      }
      if (!dropEl) {
        Player.stop();
        cell.classList.add('drag');
        dropEl = h('div', { class: 'tl-frame-drop' });
        this.layersEl.append(dropEl);
      }
      if (e.cancelable) e.preventDefault();
      // near the left or right edge the frames scroll along
      const sb = this.scroll.getBoundingClientRect();
      if (e.clientX > sb.right - 36) this.scroll.scrollLeft += 8; else if (e.clientX < sb.left + this.labelWidth() + 24) this.scroll.scrollLeft -= 8;
      this.scrollLeftSeen = this.scroll.scrollLeft; // scrolling along doesn't change the current frame
      dropAt = this.indexAtX(e.clientX - this.layersEl.getBoundingClientRect().left - this.labelWidth());
      dropEl.style.left = this.columnLeft(this.starts[dropAt] * this.slot - 4);
    };
    const release = e => {
      if (!start || e.pointerId !== start.id) return;
      if (start.pen) UI.penAt = performance.now();
      else if (!start.mouse && UI.penAt > start.at) { suppressClick = true; cleanup(); return; } // the hand under the Pencil
      if (start.mode === 'scroll') { suppressClick = true; if (performance.now() - start.t < 80) this.slideLayers(start.v || 0); }
      if (dropEl && !(start.lifted && (dropAt === i || dropAt === i + 1))) {
        suppressClick = true;
        Doc.go(i, li);
        Doc.moveFrames([i], dropAt);
      } else if (start.lifted) { // held without moving it anywhere: the frame's menu
        cleanup();
        this.frameMenu(cell, i, li);
        return;
      }
      cleanup();
    };
    const cancel = e => {
      if (e.type !== 'blur' && (!start || e.pointerId !== start.id)) return;
      suppressClick = true;
      const menu = e.type === 'pointercancel' && start && start.lifted && !dropEl; // the iPad took the touch away after the hold
      cleanup();
      if (menu) this.frameMenu(cell, i, li);
    };
    cell.addEventListener('click', () => {
      if (suppressClick) { suppressClick = false; return; }
      Player.stop();
      if (this.pick) { this.pick(i, li); return; } // Between is waiting for two frames (tween.js)
      // a second tap on the same frame soon after: its quick popup (the frame may have been drawn again in between)
      if (this.tapFrame(cell, i, li)) return;
      Doc.go(i, li);
    });
    cell.addEventListener('contextmenu', e => {
      e.preventDefault();
      suppressClick = true;
      if (start && start.lifted) return; // a hold: its menu opens when you let go
      cleanup();
      if (performance.now() - heldAt > 1500) this.frameMenu(cell, i, li);
    });
  },
  /* Double-tap a frame (Luke, 2026-12-07/08), in this order: Copy forward, Copy back, Delete (this drawing only), Copy
     (this layer's drawing, for the Paste button at the top). Also from the Painting strip (minibar.js). */
  tapFrame(anchor, i, li) {
    const now = performance.now(), last = this.lastTap;
    if (last && last.i === i && last.li === li && now - last.at < 400) { this.lastTap = null; this.quickMenu(anchor, i, li); return true; }
    this.lastTap = { i, li, at: now };
    return false;
  },
  quickMenu(anchor, i, li) {
    const l = Doc.p.layers[li];
    // a closed group (not a rigged character) works like one layer: these change all its layers (Luke, 2026-12-08)
    if (!l || (l.kind === 'group' && !Doc.plainGroup(l)) || l.rig) return;
    Doc.go(i, li);
    const drawn = Doc.inkOn(i, l), part = !!Doc.riggedGroupOf(l), once = Doc.isOnce(Doc.p.frames[i], l);
    UI.menu(anchor, [
      // a character's part: a drawing swapped in for just this frame (a smear or impact), then back to the usual one
      part ? { label: 'Just this frame', icon: 'clock', checked: once, disabled: !drawn, onClick: () => Doc.setOnce(i, l, !once) } : null,
      { label: 'Copy forward', icon: 'chevron-right', disabled: !drawn, onClick: () => Doc.copyDrawingTo(i, l, 1) },
      { label: 'Copy back', icon: 'chevron-left', disabled: !drawn, onClick: () => Doc.copyDrawingTo(i, l, -1) },
      { label: 'Delete', icon: 'trash', danger: true, disabled: Doc.isGone(i, l), onClick: () => Doc.deleteDrawing(i, l, true) },
      { label: 'Copy', icon: 'copy', disabled: !drawn, onClick: () => Doc.copyDrawing(i, l) },
    ]);
  },
  frameMenu(anchor, i, li = Doc.li) {
    Player.stop();
    Doc.go(i, li);
    const p = Doc.p, f = p.frames[i], n = p.frames.length, layer = p.layers[li], run = Doc.runOf(i, layer);
    const shared = run.start !== run.end, rig = layer.rig, isKey = rig && !!rig.keys[f.id];
    // Copy layer / Delete layer (Luke, 2026-12-17): only this layer's drawing on this frame (a closed group: all its layers')
    const one = !rig && (layer.kind !== 'group' || Doc.plainGroup(layer)), drawn = one && Doc.inkOn(i, layer);
    UI.menu(anchor, [
      rig ? { label: isKey ? 'Remove key pose' : 'Make this a key pose', icon: isKey ? 'trash' : 'figure', onClick: () => { Doc.go(i, li); Rig.edit(isKey ? 'Remove key pose' : 'Key pose', (r) => { if (isKey) delete r.keys[f.id]; else Rig.editKey(r); }); } }
        : { label: 'Make this drawing last…', icon: 'clock', hint: (run.end - run.start + 1) + (shared ? ' frames' : ' frame'), onClick: () => this.stretchPrompt(i, layer) },
      !rig && shared ? { label: 'Give this frame its own copy', icon: 'duplicate', onClick: () => Doc.detachCell(i, layer) } : null,
      '-',
      { label: 'New frame after', icon: 'chevron-right', hint: 'N', onClick: () => Doc.addFrame(i + 1) },
      { label: 'Duplicate', icon: 'duplicate', hint: 'Ctrl+D', onClick: () => Doc.duplicateFrame(i) },
      '-',
      { label: 'Copy layer', icon: 'copy', hint: 'this frame', disabled: !drawn, onClick: () => Doc.copyDrawing(i, layer) },
      { label: 'Copy frame', icon: 'copy', hint: 'all layers', onClick: () => Doc.copyFrames([i]) },
      '-',
      { label: 'Move left', icon: 'prev', disabled: i === 0, onClick: () => Doc.moveFrames([i], i - 1) },
      { label: 'Move right', icon: 'next', disabled: i === n - 1, onClick: () => Doc.moveFrames([i], i + 2) },
      '-',
      { label: 'Delete layer', icon: 'trash', hint: 'this frame', danger: true, disabled: !one || Doc.isGone(i, layer), onClick: () => Doc.deleteDrawing(i, layer, true) },
      { label: 'Delete frame', icon: 'trash', hint: 'all layers', danger: true, onClick: () => Doc.deleteFrames([i]) },
    ]);
  },

  /* ---------- popovers ---------- */
  onionPopover(anchor) {
    const o = Doc.p.settings.onion;
    const ch = () => { Doc.markDirty(); Stage.dirty(); this.updateControls(); };
    UI.popover(anchor, h('div', { style: 'display:flex;flex-direction:column;gap:8px;width:270px' },
      h('div', { class: 'section-t' }, 'Onion skin'),
      UI.toggle({ label: 'Show onion skin', value: o.on, onChange: (v) => { o.on = v; ch(); } }),
      UI.slider({ label: 'Frames before', min: 0, max: 5, value: o.before, onInput: (v) => { o.before = v; ch(); } }),
      UI.slider({ label: 'Frames after', min: 0, max: 5, value: o.after, onInput: (v) => { o.after = v; ch(); } }),
      UI.slider({ label: 'Strength', min: 5, max: 90, value: Math.round(o.opacity * 100), fmt: (v) => v + '%', onInput: (v) => { o.opacity = v / 100; ch(); } }),
      UI.toggle({ label: 'Blue before, red after', value: o.tint, onChange: (v) => { o.tint = v; ch(); } }),
      UI.toggle({ label: 'Show on top of drawing', value: o.above, onChange: (v) => { o.above = v; ch(); } }),
      UI.toggle({ label: 'Only the current layer', value: o.layerOnly, onChange: (v) => { o.layerOnly = v; ch(); } }),
    ));
  },
  fpsPopover(anchor) {
    Player.stop();
    const p = Doc.p;
    const set = (v) => { p.fps = clamp(Math.round(v), 1, 60); Doc.markDirty(); this.rebuild(); sl.set(p.fps); };
    const sl = UI.slider({ min: 1, max: 60, value: p.fps, fmt: (v) => v + ' fps', onInput: set, width: 170 });
    UI.popover(anchor, h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
      h('div', { class: 'section-t' }, 'Frames per second'),
      h('p', { class: 'ob-hint', style: 'margin:0;white-space:normal;max-width:250px' }, 'Higher is smoother but needs more drawings. 12 is the classic cartoon speed.'),
      UI.seg({ options: [6, 8, 12, 15, 24, 30, 60].map((v) => [v, String(v)]), value: p.fps, onChange: set }),
      sl,
    ));
  },

  /* ---------- sound ---------- */
  setAudioVisible(v) {
    this.audioVisible = v;
    this.rebuild();
    if (v && this.audioEl.firstElementChild) {
      const first = this.audioEl.firstElementChild.getBoundingClientRect();
      const panel = this.scroll.getBoundingClientRect();
      if (first.bottom > panel.bottom) this.scroll.scrollTop += first.bottom - panel.bottom;
    }
  },
  soundMenu(anchor) {
    UI.menu(anchor, [
      { label: 'Import a sound file…', icon: 'upload', onClick: () => Importer.pickAudio() },
      { label: 'Record your voice…', icon: 'mic', onClick: () => Recorder.open() },
      { label: 'Sound effects…', icon: 'sparkles', onClick: () => SfxBrowser.open() },
      '-',
      { label: this.audioVisible ? 'Hide sound tracks' : 'Show sound tracks', icon: 'music', onClick: () => this.setAudioVisible(!this.audioVisible) },
    ]);
  },
  findClip(id) {
    for (const t of Doc.p.audio.tracks) for (const c of t.clips) if (c.id === id) return { t, c };
    return null;
  },
  renderAudio() {
    const el = this.audioEl;
    el.textContent = '';
    el.classList.toggle('hidden', !this.audioVisible);
    if (!this.audioVisible || !Doc.p) return;
    const p = Doc.p, pps = this.slot * p.fps;
    for (const t of p.audio.tracks) {
      const row = h('div', { class: 'trk' + (t.muted ? ' muted' : '') },
        h('button', { class: 'tlabel', title: 'Track options', onclick: (e) => this.trackMenu(e.currentTarget, t.id) }, icon(t.muted ? 'mute' : 'volume'), h('span', null, t.name)));
      for (const c of t.clips) row.append(this.clipEl(c, pps));
      el.append(row);
    }
    el.append(h('div', { class: 'trk-add', style: 'position:sticky;left:0;width:max-content' },
      h('button', { class: 'btn small', onclick: (e) => this.soundMenu(e.currentTarget) }, icon('plus'), 'Add sound')));
  },
  clipEl(c, pps) {
    const wave = h('canvas', { height: 60 });
    const el = h('div', { class: 'clip' + (this.selClip === c.id ? ' sel' : ''), title: c.name, style: { left: this.columnLeft(c.start * pps), width: Math.max(8, c.dur * pps) + 'px' } },
      wave, h('span', { class: 'cn' }, c.name), h('div', { class: 'hl', title: 'Trim start' }), h('div', { class: 'hr', title: 'Trim end' }));
    const drawWave = () => {
      const pk = AudioEngine.peaksFor(c.asset);
      wave.width = Math.max(8, Math.min(8000, Math.round(c.dur * pps)));
      const x = wave.getContext('2d'), H = wave.height;
      x.clearRect(0, 0, wave.width, H);
      if (!pk) return;
      x.fillStyle = 'rgba(150,190,255,.9)';
      for (let px = 0; px < wave.width; px++) {
        const v = pk.data[Math.floor((c.offset + (px / wave.width) * c.dur) * pk.rate)] || 0;
        const hh = Math.max(1, v * H * 0.92);
        x.fillRect(px, (H - hh) / 2, 1, hh);
      }
    };
    if (AudioEngine.buffers.has(c.asset)) drawWave(); else AudioEngine.decode(c.asset).then(drawWave);
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      Player.stop();
      el.setPointerCapture(e.pointerId);
      const mode = e.target.classList.contains('hl') ? 'l' : e.target.classList.contains('hr') ? 'r' : 'move';
      const x0 = e.clientX, s0 = { start: c.start, offset: c.offset, dur: c.dur }, before = Doc.snap(), fps = Doc.p.fps;
      const buf = AudioEngine.buffers.get(c.asset), full = buf ? buf.duration : c.offset + c.dur;
      let moved = false;
      const mv = (ev) => {
        if (!moved && Math.abs(ev.clientX - x0) > 3) moved = true;
        if (!moved) return;
        const d = (ev.clientX - x0) / pps;
        const snap = (s) => (ev.altKey ? s : Math.round(s * fps) / fps);
        if (mode === 'move') c.start = Math.max(0, snap(s0.start + d));
        else if (mode === 'l') {
          let off = clamp(s0.offset + d, 0, s0.offset + s0.dur - 0.05);
          if (s0.start + (off - s0.offset) < 0) off = s0.offset - s0.start;
          const dd = off - s0.offset;
          c.offset = off; c.start = s0.start + dd; c.dur = s0.dur - dd;
        } else c.dur = clamp(s0.dur + d, 0.05, full - c.offset);
        el.style.left = this.columnLeft(c.start * pps);
        el.style.width = Math.max(8, c.dur * pps) + 'px';
        if (mode !== 'move') drawWave();
      };
      const up = ev => {
        el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
        if (ev.type === 'pointercancel') {
          if (moved) { Object.assign(c, s0); this.renderAudio(); }
          return;
        }
        if (moved) Doc.pushChange(mode === 'move' ? 'Move sound' : 'Trim sound', before);
        else { this.selClip = c.id; $$('.clip.sel', this.audioEl).forEach((x) => x.classList.remove('sel')); el.classList.add('sel'); this.clipMenu(el, c.id); }
      };
      el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
    return el;
  },
  clipMenu(anchor, id) {
    const edit = (label, fn) => Doc.change(label, () => { const f = this.findClip(id); if (f) fn(f.t, f.c); });
    const cur = this.findClip(id);
    if (!cur) return;
    UI.menu(anchor, [
      { label: 'Listen', icon: 'play', onClick: () => {
        const buf = AudioEngine.buffers.get(cur.c.asset);
        if (!buf) return;
        AudioEngine.stop();
        const ctx = AudioEngine.ensure(), src = ctx.createBufferSource();
        src.buffer = buf; src.connect(ctx.destination); src.start(0, cur.c.offset, cur.c.dur);
        AudioEngine.sources = [src];
      } },
      { label: 'Volume…', icon: 'volume', onClick: () => this.volumeDialog('Sound volume', cur.c.vol, (v) => edit('Sound volume', (t, c) => (c.vol = v))) },
      { label: 'Start at current frame', icon: 'target', onClick: () => edit('Move sound', (t, c) => (c.start = Doc.timeOf(Doc.fi))) },
      { label: 'Split at current frame', icon: 'split', onClick: () => {
        const at = Doc.timeOf(Doc.fi);
        if (at <= cur.c.start + 0.02 || at >= cur.c.start + cur.c.dur - 0.02) { UI.toast('Move to a frame inside the sound to split it'); return; }
        edit('Split sound', (t, c) => {
          const cut = at - c.start;
          t.clips.push({ ...c, id: uid(), start: at, offset: c.offset + cut, dur: c.dur - cut });
          c.dur = cut;
        });
      } },
      { label: 'Duplicate', icon: 'duplicate', onClick: () => edit('Duplicate sound', (t, c) => t.clips.push({ ...c, id: uid(), start: c.start + c.dur })) },
      '-',
      { label: 'Delete sound', icon: 'trash', danger: true, onClick: () => edit('Delete sound', (t) => { t.clips = t.clips.filter((x) => x.id !== id); }) },
    ]);
  },
  trackMenu(anchor, id) {
    const t = Doc.p.audio.tracks.find((x) => x.id === id);
    if (!t) return;
    const edit = (label, fn) => Doc.change(label, () => { const tr = Doc.p.audio.tracks.find((x) => x.id === id); if (tr) fn(tr); });
    UI.menu(anchor, [
      { label: t.muted ? 'Unmute track' : 'Mute track', icon: t.muted ? 'volume' : 'mute', onClick: () => edit('Mute track', (tr) => (tr.muted = !tr.muted)) },
      { label: 'Track volume…', icon: 'sliders', onClick: () => this.volumeDialog('Track volume', t.vol, (v) => edit('Track volume', (tr) => (tr.vol = v))) },
      { label: 'Rename track…', icon: 'edit', onClick: async () => { const n = await UI.prompt('Rename track', t.name); if (n) edit('Rename track', (tr) => (tr.name = n)); } },
      '-',
      { label: 'Delete track', icon: 'trash', danger: true, onClick: () => edit('Delete track', () => { Doc.p.audio.tracks = Doc.p.audio.tracks.filter((x) => x.id !== id); }) },
    ]);
  },
  volumeDialog(title, value, done) {
    let v = Math.round((value == null ? 1 : value) * 100);
    UI.modal({
      title, body: UI.slider({ label: 'Volume', min: 0, max: 200, value: v, fmt: (x) => x + '%', onInput: (x) => (v = x), width: 260 }),
      buttons: [{ label: 'Cancel' }, { label: 'Apply', primary: true, onClick: () => done(v / 100) }],
    });
  },
};

/* Grid of every frame: select several to copy, paste, duplicate, reverse, hold or delete together. */
const FrameViewer = {
  open() {
    const p = Doc.p;
    let sel = new Set([Doc.fi]), last = Doc.fi, multi = false;
    const grid = h('div', { class: 'fv-grid' });
    const info = h('span', { class: 'ob-hint' });
    const list = () => [...sel].sort((a, b) => a - b);
    const refresh = () => {
      [...grid.children].forEach((card, i) => {
        card.classList.toggle('sel', sel.has(i));
        card.setAttribute('aria-pressed', String(sel.has(i)));
      });
      info.textContent = sel.size + (sel.size === 1 ? ' frame selected' : ' frames selected');
      openBtn.disabled = sel.size !== 1;
    };
    const draw = () => {
      grid.textContent = '';
      const scale = Math.min(240 / p.width, 180 / p.height);
      p.frames.forEach((f, i) => {
        const c = h('canvas', { width: Math.max(1, Math.round(p.width * scale)), height: Math.max(1, Math.round(p.height * scale)), class: p.bg.transparent ? 'checker' : '' });
        Render.thumb(f, c);
        const card = h('button', { class: 'fv-card' + (i === Doc.fi ? ' cur' : '') }, c,
          h('span', null, 'Frame ' + (i + 1) + (f.hold > 1 ? ' (hold ' + f.hold + ')' : '')));
        card.addEventListener('click', e => {
          if (e.shiftKey) {
            for (let k = Math.min(last, i); k <= Math.max(last, i); k++) sel.add(k);
          } else if (multi || e.ctrlKey || e.metaKey) {
            if (sel.has(i)) sel.delete(i);
            else sel.add(i);
          } else {
            sel = new Set([i]);
          }
          last = i;
          refresh();
        });
        card.addEventListener('dblclick', () => { Doc.go(i); modal.close(); });
        UI.hold(card, () => { Doc.go(i); modal.close(); }); // iPad: touch and hold opens the frame
        grid.append(card);
      });
      refresh();
    };
    const after = fn => async () => {
      if (!sel.size) return;
      const changed = await fn(list());
      if (changed === false) return;
      sel = new Set([Doc.fi]);
      last = Doc.fi;
      draw();
    };
    const multiBtn = UI.toggle({ label: 'Select multiple', value: false, onChange: v => { multi = v; } });
    const actionsBtn = h('button', { class: 'btn small', onclick: e => UI.menu(e.currentTarget, [
      { label: 'Select all', icon: 'check', onClick: () => { sel = new Set(p.frames.map((f, i) => i)); refresh(); } },
      { label: 'Duplicate', icon: 'duplicate', disabled: !sel.size, onClick: after(frames => Doc.change('Duplicate frames', () => {
        const clones = frames.map(i => Doc.cloneFrame(p.frames[i]));
        Doc.fi = frames[frames.length - 1] + 1;
        p.frames.splice(Doc.fi, 0, ...clones);
      })) },
      { label: 'Copy', icon: 'copy', disabled: !sel.size, onClick: () => Doc.copyFrames(list()) },
      { label: 'Paste after', icon: 'paste', disabled: !Doc.clip || !sel.size, onClick: after(frames => Doc.pasteFrames(frames[frames.length - 1] + 1)) },
      { label: 'Reverse', icon: 'reverse', disabled: sel.size < 2, onClick: after(frames => Doc.reverseFrames(frames)) },
      { label: 'Hold length', icon: 'clock', disabled: !sel.size, onClick: after(async frames => {
        const value = await UI.prompt('Hold each drawing for how many frames?', String(p.frames[frames[0]].hold), 'Apply');
        if (!value || !Number.isFinite(+value) || +value < 1) return false;
        Doc.setHold(frames, +value);
      }) },
      { label: 'Delete', icon: 'trash', danger: true, disabled: !sel.size, onClick: after(frames => Doc.deleteFrames(frames)) },
    ]) }, icon('more'), 'Actions');
    const openBtn = h('button', { class: 'btn small', onclick: () => { Doc.go(list()[0]); modal.close(); } }, icon('edit'), 'Open frame');
    const modal = UI.modal({
      title: 'All frames', cls: 'xwide',
      body: h('div', { style: 'display:flex;flex-direction:column;gap:12px' },
        h('div', { class: 'fv-bar' }, multiBtn, actionsBtn, openBtn, h('div', { class: 'grow' }), info), grid),
      buttons: [{ label: 'Done', primary: true }],
    });
    draw();
  },
};
