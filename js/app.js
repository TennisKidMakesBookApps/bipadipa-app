'use strict';
/* The desktop host keeps this setting available when the drawing window is closed. */
const DesktopAutoLaunch = {
  enabled: null,
  requested: null,
  init() {
    window.chrome?.webview?.addEventListener('message', ({ data }) => {
      if (data !== 'bipadipa:watch:on' && data !== 'bipadipa:watch:off') return;
      this.enabled = data === 'bipadipa:watch:on';
      if (!this.enabled) window.BipaUpdates?.cancel?.();
      if (this.requested !== null && this.requested !== this.enabled) UI.toast('Could not change the auto-launch setting.');
      this.requested = null;
      const button = $('#auto-launch-updates');
      if (button) this.sync(button);
    });
  },
  control() {
    if (!window.chrome?.webview) return null;
    const button = h('button', { id: 'auto-launch-updates', class: 'tg', onclick: () => {
      this.requested = !this.enabled;
      button.disabled = true;
      window.chrome.webview.postMessage(this.requested ? 'bipadipa:watch:enable' : 'bipadipa:watch:disable');
    } }, h('i'), 'Auto-launch on app changes');
    this.sync(button);
    return button;
  },
  sync(button) {
    button.disabled = this.enabled === null || this.requested !== null;
    button.classList.toggle('on', this.enabled === true);
    button.setAttribute('aria-pressed', String(this.enabled === true));
  },
};
DesktopAutoLaunch.init();

/* Editor shell: toolbar, size/opacity sliders, tool options bar, settings dialogs, shortcuts, start-up. */
const Editor = {
  init() {
    // toolbar
    const tb = $('.tool-rack');
    // Drawing tools on the left; the ruler (with its on/off switch) and character rigging on the right-hand bar
    // (Luke, 2026-12-06), handed to SideBar.init below.
    const primaryTools = ['brush', 'eraser', 'select', 'fill', 'shape', 'ruler', 'rig'], rightTools = ['ruler', 'rig'], right = [];
    for (const id of primaryTools) {
      const t = Tools.defs[id];
      const btn = h('button', { class: 'tool', dataset: { tool: id }, title: `${t.name} (${t.key.toUpperCase()})`, 'aria-label': t.name,
        onclick: () => {
          if (performance.now() - (UI.heldAt || 0) < 900) return; // the tap that ends a hold (settings opened)
          // double-tap: the tool stays picked and its full settings open (Luke, 2026-12-21), like touch and hold
          if (UI.twice('tool:' + id)) { Tools.set(id); this.toggleOptions(true); return; }
          // tapping the picked tool again deselects it: nothing picked, nothing highlighted (Luke, 2026-12-07)
          if (Tools.id === id) { Tools.none(); return; }
          Tools.set(id);
          if (id === 'rig') this.toggleOptions(true); // the ruler doesn't open settings
        } }, icon(t.icon));
      // touch and hold (or right-click) a tool: its full settings
      UI.hold(btn, () => { Tools.set(id); this.toggleOptions(true); });
      const onRight = rightTools.includes(id);
      if (onRight) right.push(btn); else tb.append(btn);
      if (id === 'ruler') {
        // On/off switch for the ruler: while on, it stays on the canvas whatever tool you pick.
        this.rulerSwitch = h('button', { class: 'tool ruler-switch', onclick: () => {
          const on = !Ruler.isOn();
          Ruler.setOn(on);
          UI.toast(on ? 'Ruler on. It stays while you use any tool; the brush and eraser follow it.' : 'Ruler off', 2200);
        } }, h('span', { class: 'rs-dot' }), h('span', { class: 'rs-t' }));
        right.push(this.rulerSwitch);
        Bus.on('ruler', () => this.syncRulerSwitch());
        Bus.on('project', () => this.syncRulerSwitch());
        this.syncRulerSwitch();
      }
    }
    this.secondary = Tools.order.filter((id) => !primaryTools.includes(id) && !Tools.defs[id].hidden);
    this.moreTools = h('button', { class: 'tool more-tools', title: 'More tools', 'aria-label': 'More tools', 'aria-haspopup': 'menu',
      onclick: () => {
        this.toggleOptions(false);
        if (UI.floatOpenFor(this.moreTools)) { UI.closeFloat(); return; }
        UI.menu(this.moreTools, this.secondary.map((id) => {
          const t = Tools.defs[id];
          return { label: t.name, icon: t.icon, hint: t.key.toUpperCase(), checked: Tools.id === id, onClick: () => Tools.set(id) };
        }));
      } }, icon('more'));
    tb.append(this.moreTools);
    tb.append(h('div', { class: 'tb-sep' }));
    this.swatch = h('button', { class: 'swatch', title: 'Drawing colour', 'aria-label': 'Drawing colour',
      onclick: (e) => { this.toggleOptions(false); ColorPicker.open(e.currentTarget); } }, h('i'));
    this.optionsButton = h('button', { class: 'tool options-button', title: 'Tool settings', 'aria-label': 'Tool settings',
      'aria-controls': 'tool-panel', 'aria-expanded': 'false', onclick: () => this.toggleOptions() }, icon('sliders'), h('span'));
    tb.append(this.swatch, this.optionsButton);
    Characters.init();
    SideBar.init(this.swatch, right); // the colour, the ruler and rigging, and Characters live in the right-hand column
    MiniBar.init();
    this.optionsPanel = $('#tool-panel');
    $('#close-options').onclick = () => { this.toggleOptions(false); this.optionsButton.focus(); };
    document.addEventListener('pointerdown', (e) => {
      // Rig settings stay open while posing on the canvas or moving through frames.
      if (this.optionsOpen && !e.target.closest('#tool-panel, #toolbar, .tool[data-tool]') && !(Tools.id === 'rig' && e.target.closest('#stage, #timeline'))) this.toggleOptions(false);
    }, true);
    // top bar
    $('#btn-home').onclick = () => (Characters.making() ? Characters.done() : this.close()); // a character goes back to its animation
    $('#proj-name').onclick = async () => { const n = await UI.prompt('Rename animation', Doc.p.name); if (n) { Doc.p.name = n; $('#proj-name').textContent = n; Doc.markDirty(); } };
    // Copy, Paste and Paste next in the top bar (Luke, 2026-12-07 and 12-17): Copy takes only what is lassoed, or else the
    // whole frame (all layers); Paste puts it on this frame, Paste next on the one after it (Doc.paste). Always shown;
    // greyed when they can't do anything.
    const clipBtn = (label, glyph, fn) => h('button', { class: 'chip', title: label, onclick: () => { Player.stop(); fn(); } }, icon(glyph), h('span', { class: 'lb-t' }, label));
    this.pasteBtn = clipBtn('Paste', 'paste', () => Doc.paste());
    this.pasteNextBtn = clipBtn('Paste next', 'paste-next', () => Doc.paste(true));
    this.copyBtn = clipBtn('Copy', 'copy', () => (Selection.floating ? Selection.copy() : Doc.copyFrames([Doc.fi])));
    const clipPair = h('div', { class: 'clip-pair', id: 'clip-pair' }, this.copyBtn, this.pasteBtn, this.pasteNextBtn);
    $('.history-pair').before(clipPair);
    const syncPaste = () => {
      this.pasteBtn.disabled = this.pasteNextBtn.disabled = !Doc.clip;
      this.pasteBtn.title = Doc.clip ? 'Paste on this frame' : 'Paste (copy something first)';
      this.pasteNextBtn.title = Doc.clip ? 'Paste on the next frame' : 'Paste on the next frame (copy something first)';
    };
    Bus.on('clipboard', syncPaste); syncPaste();
    let copyRaf = 0; // nothing drawn on this frame: nothing to copy
    const syncCopy = () => { if (copyRaf) return; copyRaf = requestAnimationFrame(() => {
      copyRaf = 0;
      const sel = !!Selection.floating, empty = !sel && (!Doc.p || !Doc.p.frames[Doc.fi] || Doc.frameEmpty(Doc.fi));
      this.copyBtn.disabled = empty; this.copyBtn.title = empty ? 'Copy (nothing is drawn on this frame)' : sel ? 'Copy what is lassoed' : 'Copy this frame';
    }); };
    for (const ev of ['frame', 'content', 'history', 'structure', 'project', 'layer', 'selection']) Bus.on(ev, syncCopy);
    syncCopy();
    $('#btn-undo').onclick = () => History.undo();
    $('#btn-redo').onclick = () => History.redo();
    $('#btn-layers').onclick = () => LayersPanel.toggle();
    $('#mode-chip').onclick = () => Modes.chooseDialog();
    $('#btn-menu').onclick = (e) => this.moreMenu(e.currentTarget);
    $('#btn-export').onclick = () => Exporter.open();
    // Studio (the frames and layers at the bottom are shown) or Painting (hidden: just the drawing). The button says
    // which one you are in; tap it to switch.
    // Mega Studio (2026-12-09) is the third choice: the button opens Painting / Studio / Mega Studio (mega.js).
    this.studioBtn = h('button', { class: 'chip', id: 'btn-studio', onclick: (e) => Mega.workspaceMenu(e.currentTarget) }, h('span'), h('span', { class: 'lb-t' }));
    $('#btn-export').before(this.studioBtn);
    Mega.init();
    Mega.setWorkspace(Mega.ws());
    Bus.on('tool', () => { this.toggleOptions(false); this.refreshTool(); });
    Bus.on('color', (c) => this.updateSwatch(c));
    Bus.on('history', () => { $('#btn-undo').disabled = !History.undos.length; $('#btn-redo').disabled = !History.redos.length; });
    Bus.on('clipboard', () => { if (this.optionsOpen && Tools.id === 'select') OptionsBar.render(); });
    Bus.on('ruler', () => { if (this.optionsOpen && Tools.id === 'ruler') OptionsBar.syncRuler(); });
    Bus.on('project', () => this.refreshChrome());
    Bus.on('structure', () => this.refreshChrome());
    this.updateSwatch(Prefs.d.color);
  },
  updateSwatch(color) {
    this.swatch.firstChild.style.background = color;
    this.swatch.title = 'Drawing colour ' + color;
    this.swatch.setAttribute('aria-label', this.swatch.title);
  },
  toggleOptions(show = !this.optionsOpen) {
    this.optionsOpen = show;
    this.optionsButton.setAttribute('aria-expanded', String(show));
    this.optionsPanel.classList.toggle('hidden', !show);
    if (show) {
      UI.closeFloat();
      OptionsBar.render();
      $('#close-options').focus({ preventScroll: true });
    }
  },
  /* Update the header when the canvas format or layer count changes. */
  refreshChrome() {
    const p = Doc.p;
    if (!p) return;
    const chip = $('#mode-chip');
    chip.textContent = `${p.width} × ${p.height}`;
    chip.title = `${Modes.label(p)} · Change canvas format`;
    $('#layer-count').textContent = p.layers.length;
  },
  syncRulerSwitch() {
    const b = this.rulerSwitch, on = !!Prefs.tool('ruler').on;
    if (!b) return;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? 'Ruler is on: click to turn it off' : 'Ruler is off: click to turn it on (it stays on for every tool)';
    b.setAttribute('aria-label', b.title);
    b.lastChild.textContent = on ? 'ON' : 'OFF';
  },
  refreshTool() {
    $$('.tool[data-tool]').forEach((b) => {
      const selected = b.dataset.tool === Tools.id;
      b.classList.toggle('on', selected);
      b.setAttribute('aria-pressed', String(selected));
    });
    const secondaryActive = this.secondary.includes(Tools.id);
    this.moreTools.classList.toggle('on', secondaryActive);
    this.moreTools.replaceChildren(icon(secondaryActive ? Tools.cur.icon : 'more'));
    this.moreTools.title = secondaryActive ? Tools.cur.name + ' · More tools' : 'More tools';
    this.moreTools.setAttribute('aria-label', this.moreTools.title);
    this.updateToolSummary();
  },
  setPainting(on, remember = true) {
    Prefs.d.painting = on;
    if (remember) Prefs.save();
    $('#editor').classList.toggle('painting', on);
    MiniBar.render();
    const b = this.studioBtn;
    const mega = !on && Prefs.d.workspace === 'mega';
    b.firstChild.replaceChildren(icon(on ? 'brush' : mega ? 'sparkles' : 'frames'));
    b.lastChild.textContent = on ? 'Painting' : mega ? 'Mega Studio' : 'Studio';
    b.title = (on ? 'Painting: just the drawing' : mega ? 'Mega Studio: camera, moves, effects and more' : 'Studio: frames and layers at the bottom') + '. Tap to pick Painting, Studio or Mega Studio';
    b.setAttribute('aria-label', b.title);
    b.classList.toggle('on', !on);
  },
  updateToolSummary() {
    SideBar.render();
    const s = Prefs.tool(Tools.id) || {};
    const size = s.size ? s.size + ' px' : '';
    this.optionsButton.lastChild.textContent = size;
    this.optionsButton.title = Tools.cur.name + ' settings' + (size ? ' · ' + size : '');
    this.optionsButton.setAttribute('aria-label', this.optionsButton.title);
  },
  showScreen(name) {
    $('#gallery').classList.toggle('hidden', name !== 'gallery');
    $('#editor').classList.toggle('hidden', name !== 'editor');
  },

  /* ---------- open / create / close ---------- */
  async open(id) {
    const prog = UI.progress('Opening animation');
    try {
      const { meta, cells, audio } = await DB.loadProject(id);
      const p = {
        id: meta.id, name: meta.name, width: meta.width, height: meta.height, fps: meta.fps || 12, mode: Modes.get(meta.mode) ? meta.mode : null, created: meta.created, modified: meta.modified,
        character: !!meta.character,
        bg: { color: (meta.bg && meta.bg.color) || '#ffffff', transparent: !!(meta.bg && meta.bg.transparent), fit: (meta.bg && meta.bg.fit) || 'contain', image: null, blob: (meta.bg && meta.bg.blob) || null },
        layers: meta.layers.map((l) => ({ ...Doc.newLayer(l.name), ...l })),
        frames: [], audio: { tracks: (meta.audio && meta.audio.tracks) || [], assets: {} },
        settings: mergeInto(Doc.defaultSettings(), meta.settings || {}),
      };
        // Camera keys, markers and controllers use dynamic IDs outside the default settings schema.
        if (meta.settings?.mega && typeof meta.settings.mega === 'object' && !Array.isArray(meta.settings.mega)) {
          p.settings.mega = meta.settings.mega;
        }
      if (p.bg.blob) { try { p.bg.image = await blobToCanvas(p.bg.blob); } catch (e) { console.warn(e); } }
      if (meta.ref && meta.ref.blob) { try { p.ref = { ...meta.ref, image: await blobToCanvas(meta.ref.blob) }; } catch (e) { console.warn('The reference photo could not be read', e); } }
      for (const l of p.layers) {
        if (!l.rig) continue;
        try { l.rig = await Rig.fromData(l.rig); } catch (e) { console.warn('A character could not be read', e); l.rig = undefined; }
      }
      const layerIds = new Set(p.layers.map((l) => l.id)), jobs = [];
      for (const fm of meta.frames) {
        const f = { id: fm.id, hold: fm.hold || 1, cells: {}, v: 1, once: { ...(fm.once || {}) }, gone: { ...(fm.gone || {}) } };
        for (const lid in fm.cells) { const cid = fm.cells[lid], rec = cells.get(cid); if (rec && layerIds.has(lid)) jobs.push([f, lid, cid, rec]); }
        p.frames.push(f);
      }
      if (!p.frames.length) p.frames.push(Doc.newFrame());
      // A drawing stretched over several frames is stored once; those frames share one Cell again.
      const shared = new Map();
      const cellFor = (cid, rec) => {
        if (!shared.has(cid)) shared.set(cid, recToCanvas(rec).then((c) => {
          const cell = new Cell(c, rec.x, rec.y, cid);
          cell.saved = cell.version;
          return MegaVector.restore(cell, meta.vectorCells?.[cid]);
        }));
        return shared.get(cid);
      };
      for (let i = 0; i < jobs.length; i += 16) {
        if (prog.cancelled) { prog.close(); return; }
        await Promise.all(jobs.slice(i, i + 16).map(async ([f, lid, cid, rec]) => {
          try { f.cells[lid] = await cellFor(cid, rec); }
          catch (e) { console.warn('A damaged drawing was skipped', e); }
        }));
        prog.set((i + 16) / jobs.length, `Loading drawings ${Math.min(i + 16, jobs.length)} of ${jobs.length}`);
      }
      const usedAudio = new Set();
      for (const t of p.audio.tracks) for (const c of t.clips) usedAudio.add(c.asset);
      for (const [aid, rec] of audio) if (usedAudio.has(aid)) p.audio.assets[aid] = { name: rec.name, mime: rec.mime, bytes: rec.bytes };
      Saver.savedAudio = new Set(Object.keys(p.audio.assets));
      DB.removeUnused(id, new Set(jobs.map((j) => j[2])), usedAudio).catch((e) => console.warn(e));
      BoneRig.upgrade(p); // characters saved on one layer (before groups) become a group of layers
      Doc.splitSharedRuns(p); // a stretched drawing that got split by a gap: each part gets its own copy
      const renamed = Doc.renameOldGroups(p);
      prog.close();
      this.start(p, meta.fi || 0, meta.li || 0);
      if (renamed) Doc.markDirty();
      requestAnimationFrame(() => { if (Doc.p === p) Rigger.restore(meta.modified || 0); }); // an unfinished character comes back
      Doc.trimEmptyEnd();
      DB.getThumb(id).then(async (t) => { if (!t && Doc.p === p) await DB.putThumb(id, await Render.projectThumb()); }).catch(() => {});
    } catch (e) {
      console.error(e);
      prog.close();
      // a part of the app is missing (broken saved copy on the iPad): load fresh once, else say where it broke
      if (e instanceof ReferenceError && /^https?:/.test(location.protocol) && loadFresh.once()) return;
      UI.alert('Could not open this animation', e.message + '\n\nVersion ' + APP_VERSION + '\n' + String(e.stack || '').split('\n').slice(0, 3).join('\n'));
    }
  },
  create(opts) {
    const p = Doc.create(opts);
    Saver.savedAudio = new Set();
    this.start(p, 0, 0);
    Doc.markDirty();
    Saver.save();
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (_) {}
  },
  start(p, fi, li) {
    AudioEngine.reset();
    this.toggleOptions(false);
    History.clear();
    this.showScreen('editor');
    LayersPanel.toggle(Prefs.d.layersDrawerOpen && innerWidth >= 900, false);
    Stage.w = 0;
    Doc.open(p, fi, li);
    Stage.setupDoc();
    Stage.resize();
    $('#proj-name').textContent = p.name;
    Saver.status('Saved');
    this.refreshTool();
    AudioEngine.decodeAll().then(() => Timeline.renderAudio());
  },
  async close() {
    if (Tween.working) { UI.toast('Finishing the in-betweens…', 4000); const p = Doc.p; await Promise.race([Tween.working, new Promise((r) => setTimeout(r, 20000))]); if (Doc.p !== p) return false; }
    Player.stop();
    if (Selection.floating) Selection.commit();
    Tools.cancelActive();
    Tween.stop();
    UI.closeFloat();
    if (!await Saver.save()) return false;
    Characters.back = null;
    AudioEngine.reset();
    Doc.close();
    Gallery.show();
    return true;
  },

  /* ---------- background ---------- */
  bgChanged() {
    Doc.rev++;
    Stage.checker = null;
    Doc.markDirty(); Stage.dirty(); Timeline.rebuild(); LayersPanel.render();
  },
  async setBackgroundImage(file) {
    const p = Doc.p;
    p.bg.image = await blobToCanvas(file);
    p.bg.blob = file;
    this.bgChanged();
    UI.toast('Background picture added');
  },

  /* ---------- dialogs ---------- */
  projectSettings(focus) {
    const p = Doc.p;
    const name = h('input', { class: 'inp', value: p.name, maxlength: 80, oninput: (e) => { p.name = e.target.value || 'Animation'; $('#proj-name').textContent = p.name; Doc.markDirty(); } });
    const color = h('input', { type: 'color', value: p.bg.color, oninput: (e) => { p.bg.color = e.target.value; this.bgChanged(); } });
    const imgRow = h('div', { class: 'row' });
    const drawImgRow = () => {
      imgRow.textContent = '';
      imgRow.append(h('button', { class: 'btn small', onclick: async () => { const [f] = await pickFiles('image/*'); if (f) { await this.setBackgroundImage(f); drawImgRow(); } } }, icon('image'), p.bg.image ? 'Change picture' : 'Add a picture'));
      if (p.bg.image) {
        imgRow.append(
          UI.seg({ options: [['contain', 'Fit'], ['cover', 'Fill'], ['stretch', 'Stretch'], ['center', 'Actual size']], value: p.bg.fit, onChange: (v) => { p.bg.fit = v; this.bgChanged(); } }),
          h('button', { class: 'btn small danger', onclick: () => { p.bg.image = null; p.bg.blob = null; this.bgChanged(); drawImgRow(); } }, icon('trash'), 'Remove'));
      }
    };
    drawImgRow();
    const m0 = Modes.of(p);
    const body = h('div', { style: 'display:flex;flex-direction:column;gap:16px' },
      UI.field('Name', name),
      UI.field('Made for', h('div', { class: 'row' },
        Modes.glyph(p.width, p.height, m0 ? m0.kind : 'custom'), h('b', null, m0 ? m0.name : 'Your own size'),
        h('button', { class: 'btn small', onclick: () => { m.close(); Modes.chooseDialog(); } }, icon('edit'), 'Change…')),
        h('span', { class: 'note' }, 'Switching to YouTube, Shorts or another mode changes the size and resizes your drawings automatically.')),
      UI.field('Frames per second', UI.slider({ min: 1, max: 60, value: p.fps, fmt: (v) => v + ' fps', width: 220, onInput: (v) => { p.fps = v; Doc.markDirty(); Timeline.rebuild(); } })),
      UI.field('Background colour', h('div', { class: 'row' },
        UI.seg({ options: [['color', 'Colour'], ['transparent', 'Transparent']], value: p.bg.transparent ? 'transparent' : 'color', onChange: (v) => { p.bg.transparent = v === 'transparent'; this.bgChanged(); } }), color)),
      UI.field('Background picture', imgRow, h('span', { class: 'note' }, 'The picture sits behind every frame. It is not part of any layer.')),
      UI.field('Canvas size', h('div', { class: 'row' }, h('span', null, p.width + ' × ' + p.height + ' pixels'),
        h('button', { class: 'btn small', onclick: () => { m.close(); this.resizeDialog(); } }, icon('crop'), 'Change size…'))),
    );
    const m = UI.modal({ title: 'Project settings', cls: 'wide', body, buttons: [{ label: 'Done', primary: true }] });
    if (focus === 'bg') color.focus();
  },
  resizeDialog() {
    const p = Doc.p, st = { w: p.width, h: p.height, how: 'fit', anchor: 'c' };
    const anchorField = UI.field('Line up at', UI.select({ options: [['c', 'Centre'], ['tl', 'Top left'], ['t', 'Top'], ['tr', 'Top right'], ['l', 'Left'], ['r', 'Right'], ['bl', 'Bottom left'], ['b', 'Bottom'], ['br', 'Bottom right']], value: 'c', onChange: (v) => (st.anchor = v) }));
    anchorField.classList.add('hidden');
    UI.modal({
      title: 'Change canvas size',
      body: h('div', { style: 'display:flex;flex-direction:column;gap:14px' },
        h('div', { class: 'row' },
          h('input', { class: 'inp num', type: 'number', min: 16, max: 8192, value: st.w, oninput: (e) => (st.w = +e.target.value) }), '×',
          h('input', { class: 'inp num', type: 'number', min: 16, max: 8192, value: st.h, oninput: (e) => (st.h = +e.target.value) }), 'pixels'),
        UI.field('Drawings', UI.seg({ options: [['fit', 'Resize to fit'], ['fill', 'Resize to fill (cuts edges)'], ['keep', 'Keep their size']], value: 'fit', onChange: (v) => { st.how = v; anchorField.classList.toggle('hidden', v !== 'keep'); } })),
        anchorField,
        h('p', null, 'You can undo this. For YouTube, Shorts and other sizes, use "Made for" instead.')),
      buttons: [{ label: 'Cancel' }, { label: 'Change size', primary: true, onClick: () => { Doc.resizeCanvas(st.w || p.width, st.h || p.height, st.how, st.anchor); } }],
    });
  },
  gridPopover(anchor) {
    const g = Doc.p.settings.grid;
    const ch = () => { Doc.markDirty(); Stage.dirtyOverlay(); };
    const m = Modes.of();
    UI.popover(anchor, h('div', { style: 'display:flex;flex-direction:column;gap:8px;width:250px' },
      h('div', { class: 'section-t' }, 'Guides'),
      m && m.safe ? [UI.toggle({ label: 'Safe area for ' + m.name, value: g.safe, onChange: (v) => { g.safe = v; ch(); } }),
        h('p', { class: 'ob-hint', style: 'margin:0 0 4px;white-space:normal' }, `${m.app}'s buttons and captions cover the edges of the video. Keep faces and words inside the dashed box.`)] : null,
      UI.toggle({ label: 'Grid', value: g.on, onChange: (v) => { g.on = v; ch(); } }),
      UI.slider({ label: 'Grid size', min: 8, max: 256, value: g.size, onInput: (v) => { g.size = v; ch(); } }),
      UI.toggle({ label: 'Thirds', value: g.thirds, onChange: (v) => { g.thirds = v; ch(); } }),
      UI.toggle({ label: 'Centre lines', value: g.center, onChange: (v) => { g.center = v; ch(); } }),
      h('p', { class: 'ob-hint', style: 'margin:0;white-space:normal' }, 'Guides only show while you draw. They are never exported.')));
  },
  moreMenu(anchor) {
    UI.menu(anchor, [
      ...(window.BipaUpdates?.pending ? [{ label: 'Restart to update', icon: 'refresh', onClick: () => BipaUpdates.apply() }, '-'] : []),
      { label: 'Import', icon: 'upload', onClick: () => Importer.menu(anchor) },
      { label: 'Project settings', icon: 'settings', onClick: () => this.projectSettings() },
      { label: 'Grid and guides', icon: 'grid', onClick: () => this.gridPopover(anchor) },
      { label: 'Mirror the view', icon: 'flip-h', hint: 'M', checked: Stage.flip, onClick: () => Stage.toggleFlip() },
      '-',
      { label: 'Preferences', icon: 'settings', onClick: () => this.preferences() },
    ]);
  },
  applyPrefs() {
    Looks.apply();
    document.documentElement.classList.toggle('lefty', !!Prefs.d.lefty);
  },
  preferences() {
    const d = Prefs.d, set = (k) => (v) => { d[k] = v; Prefs.save(); this.applyPrefs(); Stage.dirty(); };
    UI.modal({
      title: 'Preferences',
      body: h('div', { style: 'display:flex;flex-direction:column;gap:10px;align-items:flex-start' },
        Looks.control(),
        DesktopAutoLaunch.control(),
        UI.toggle({ label: 'Left-handed (tools on the right)', value: d.lefty, onChange: set('lefty') }),
        UI.toggle({ label: 'Pen pressure from stylus or tablet', value: d.pressure, onChange: set('pressure') }),
        UI.toggle({ label: 'Draw with the pen only (fingers move the view)', value: d.stylusOnly, onChange: (v) => { d.stylusChosen = true; set('stylusOnly')(v); } }),
        UI.toggle({ label: 'Two-finger tap to undo, three to redo', value: d.twoFingerTap, onChange: set('twoFingerTap') }),
        UI.toggle({ label: 'Show brush outline', value: d.cursor, onChange: set('cursor') }),
        UI.toggle({ label: 'Colour picker goes back to the last tool', value: Prefs.tool('pick').back, onChange: (v) => { Prefs.tool('pick').back = v; Prefs.save(); } })),
      buttons: [{ label: 'Done', primary: true }],
    });
  },
  shortcuts() {
    const rows = [
      ['B / E / L / G', 'Brush, eraser, lasso, fill'], ['T / U / I / H', 'Text, shapes, colour picker, move view'],
      ['Shift+R', 'Shape ruler'], ['[ and ]', 'Smaller / bigger brush'], ['Shift + click', 'Straight line from the last stroke'],
      ['Alt + click or right-click', 'Pick a colour'], ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo'],
      ['Enter', 'Play / pause (or finish a selection)'], [', and .  or  ← →', 'Previous / next frame'], ['Home / End', 'First / last frame'],
      ['N', 'New frame'], ['Ctrl+D', 'Duplicate frame'], ['O', 'Onion skin on / off'], ['↑ / ↓', 'Layer above / below'],
      ['Ctrl+C / X / V', 'Copy / cut / paste'], ['Ctrl+A', 'Select everything on the layer'], ['Delete', 'Delete selection, or clear the layer in this frame'],
      ['Arrow keys (with a selection)', 'Nudge by 1 pixel (Shift: 10)'], ['Esc', 'Cancel selection'],
      ['Space + drag, middle mouse', 'Move the view'], ['Mouse wheel', 'Zoom (Alt: rotate)'], ['0 / 1', 'Fit / actual size'], ['R', 'Reset rotation'], ['M', 'Mirror the view'],
      ['Wheel over timeline', 'Move the playhead'], ['Shift + wheel over timeline', 'Scroll through layers'],
      ['Ctrl+S', 'Save now'], ['Ctrl+E', 'Export'], ['Two-finger tap', 'Undo (touch screens)'],
    ];
    UI.modal({ title: 'Keyboard shortcuts', cls: 'wide', body: h('div', { class: 'keys' }, rows.flatMap(([k, v]) => [h('div', null, ...k.split(' / ').flatMap((x, i) => [i ? ' / ' : null, h('kbd', null, x)])), h('div', null, v)])), buttons: [{ label: 'Done', primary: true }] });
  },
};

/* ---------- tool options bar ---------- */
/* Controls for the current tool. Changes also update the compact size readout. */
const OptionsBar = {
  syncRuler(committedInput) {
    if (Tools.id !== 'ruler' || !Doc.p) return;
    const guide = Ruler.guide();
    for (const input of $$('#optbar [data-ruler-measure]')) {
      if (input === document.activeElement && input !== committedInput) continue;
      input.value = Math.round(guide[input.dataset.rulerMeasure] * 10) / 10;
    }
  },
  render() {
    const el = $('#optbar'), id = Tools.id, s = Prefs.tool(id) || {};
    $('#options-heading').textContent = Tools.cur.name + ' settings';
    el.replaceChildren();
    $('#tool-panel').classList.toggle('rig-wide', id === 'rig');
    if (id === 'rig') { Rig.renderOptions(el); return; }
    const save = () => { Prefs.save(); Editor.updateToolSummary(); };
    const set = (key, value) => { s[key] = value; save(); };
    const select = (label, options, value, onChange) => {
      const control = UI.select({ options, value, onChange });
      control.setAttribute('aria-label', label);
      return h('label', { class: 'setting-row' }, h('span', null, label), control);
    };
    const slider = (label, key, min, max, format, scale = 1, step = 1) =>
      UI.slider({ label, min, max, step, value: s[key] * scale, fmt: format, onInput: (v) => {
        set(key, v / scale);
        if (key === 'size') Stage.dirtyOverlay();
      } });
    const toggle = (label, key) => UI.toggle({ label, value: s[key], onChange: (v) => set(key, v) });
    const button = (label, glyph, action) => h('button', { class: 'btn small', onclick: action }, icon(glyph), label);
    const pixels = (v) => v + ' px', percent = (v) => v + '%';
    const types = id === 'eraser' ? ERASER_TYPES : BRUSH_TYPES;
    const brushNames = Object.entries(types).map(([k, v]) => [k, v.name]);
    if (id === 'brush' || id === 'eraser') {
      el.append(select('Tip', brushNames, s.type, (v) => {
        const prev = types[s.type], next = types[v];
        if (next.opacity) s.opacity = next.opacity;
        else if (prev && prev.opacity) s.opacity = 1;
        set('type', v);
        this.opacityControl.set(Math.round(s.opacity * 100));
      }));
    }
    if (id === 'ruler') {
      const choose = select('Shape', Ruler.kinds, s.kind, (kind) => {
        Ruler.setKind(kind);
        this.render();
        $('#optbar select').focus({ preventScroll: true });
      });
      const measure = (key, label) => {
        const angle = key === 'angle';
        const input = h('input', { id: 'ruler-' + key, class: 'inp', type: 'number', step: 'any', min: angle ? null : 1,
          'aria-label': label + (angle ? ' in degrees' : ' in pixels'), dataset: { rulerMeasure: key },
          oninput: e => {
            const value = e.target.valueAsNumber;
            if (!Number.isFinite(value) || (!angle && value < 1)) return;
            if (angle) Ruler.setAngle(value);
            else Ruler.resize(key, value);
          },
          onblur: e => this.syncRuler(e.target) });
        return h('label', { class: 'ruler-measure' }, label + (angle ? ' (°)' : ' (px)'), input);
      };
      const line = s.kind === 'line', locked = Ruler.isLocked();
      const lockBtn = h('button', { class: 'btn small ruler-lock' + (locked ? ' on' : ''), 'aria-pressed': String(locked),
        onclick: () => { Ruler.setLocked(!locked); this.render(); } }, icon(locked ? 'lock' : 'unlock'), locked ? 'Unlock ruler' : 'Lock ruler');
      const offBtn = h('button', { class: 'btn small', onclick: () => { Ruler.setOn(false); Tools.set(Tools.prev === 'ruler' ? 'brush' : Tools.prev); } },
        icon('close'), 'Turn ruler off');
      el.append(h('div', { class: 'setting-actions' }, lockBtn, offBtn));
      const measures = h('div', { class: 'ruler-measures' },
        measure('width', line ? 'Length' : 'Width'), line ? null : measure('height', 'Height'), measure('angle', 'Angle'));
      el.append(choose, measures);
      let sides = null;
      if (s.kind === 'polygon' || s.kind === 'star') {
        sides = UI.slider({ label: s.kind === 'star' ? 'Points' : 'Sides', min: 3, max: 16,
          value: s.sides, onInput: value => Ruler.setSides(value) });
        el.append(sides);
      }
      // A locked ruler keeps its place, size and shape until it's unlocked.
      if (locked) for (const c of [...$$('input, select, button', choose), ...$$('input', measures), ...(sides ? $$('input', sides) : [])]) c.disabled = true;
      this.syncRuler();
    }
    if ('size' in s && id !== 'text') el.append(slider('Size', 'size', 1, 250, pixels, 1, 0.5));
    if ('opacity' in s) {
      this.opacityControl = slider('Opacity', 'opacity', 1, 100, percent, 100);
      el.append(this.opacityControl);
    }
    if (id === 'brush' || id === 'eraser') {
      el.append(slider('Smoothing', 'smoothing', 0, 100, percent));
      if (Ruler.isOn()) {
        el.append(UI.toggle({ label: 'Follow the ruler', value: true, onChange: (v) => { Ruler.setOn(v); this.render(); } }));
      }
      if (id === 'brush') {
        el.append(UI.toggle({ label: 'Join line ends smoothly', value: s.joins !== false, title: 'A line that starts or ends on the end of another line joins it as one smooth line',
          onChange: (v) => set('joins', v) }));
        el.append(UI.toggle({ label: 'Connect ends to lines', value: !!s.snap, title: 'A line that starts or stops just short of a line on this layer reaches it exactly. With no line right there, the end stays where you put it.',
          onChange: (v) => set('snap', v) }));
        el.append(select('Symmetry', [['off', 'Off'], ['v', 'Left–right'], ['h', 'Top–bottom'], ['both', 'Four-way']],
          Prefs.d.symmetry, (v) => { Prefs.d.symmetry = v; save(); Stage.dirtyOverlay(); }));
      } else {
        el.append(button('Clear layer in this frame', 'trash', () => Doc.clearFrame(Doc.fi, true)));
      }
    } else if (id === 'fill' || id === 'select') {
      const filling = id === 'fill';
      const modes = filling ? [['bucket', 'Bucket'], ['lasso', 'Lasso fill']] : [['lasso', 'Lasso'], ['rect', 'Rectangle'], ['wand', 'Magic wand']];
      el.append(select('Mode', modes, s.mode, (v) => { set('mode', v); this.render(); }));
      if (s.mode === 'bucket') {
        el.append(select('Sample', [['all', 'All layers'], ['layer', 'This layer']], s.sample, (v) => set('sample', v)));
      }
      if (s.mode === 'bucket' || s.mode === 'wand') el.append(slider('Tolerance', 'tolerance', 0, 100, percent));
      if (s.mode === 'bucket') el.append(slider('Close gaps', 'gap', 0, 30, pixels), slider('Grow', 'expand', 0, 4, pixels));
      if (!filling) {
        el.append(select('Moving it', [['lift', 'Lift it out (it comes loose)'], ['connect', 'Keep lines connected (new lines join it up)']], s.connect ? 'connect' : 'lift', (v) => Selection.setConnect(v === 'connect')));
        const paste = button('Paste', 'paste', () => { Editor.toggleOptions(false); Selection.paste(); });
        paste.disabled = !Selection.clip;
        el.append(h('div', { class: 'setting-actions' }, button('Select all', 'select-rect', () => { Editor.toggleOptions(false); Selection.all(); }), paste));
      }
    } else if (id === 'text') {
      el.append(select('Font', installedFonts().map((f) => [f, f]), installedFonts().includes(s.font) ? s.font : installedFonts()[0], (v) => set('font', v)),
        h('label', { class: 'setting-row' }, 'Text size', h('input', { class: 'inp num', type: 'number', min: 6, max: 600, value: s.size,
          onchange: (e) => { const n = clamp(+e.target.value || 12, 6, 600); e.target.value = n; set('size', n); } })));
    } else if (id === 'ruler') {
      el.append(button('Draw outline', 'brush', () => Ruler.stamp()),
        h('p', { class: 'ruler-hint' }, Ruler.isLocked()
          ? 'The ruler is locked. Draw anywhere and your line follows its shape, at any size, around the same centre. The brush and eraser follow it too.'
          : 'Draw anywhere outside the shape and your line follows it, at any size, around the same centre. Drag inside the shape or the handles to move, resize or rotate it. Lock it to draw inside it too. The brush and eraser follow it while it is on.'));
    } else if (id === 'shape') {
      el.append(select('Shape', SHAPES.map(([k, name]) => [k, name]), s.shape, (v) => { set('shape', v); this.render(); }));
      el.append(toggle('Filled shape', 'filled'));
      if (s.shape === 'polygon' || s.shape === 'star') el.append(slider(s.shape === 'star' ? 'Points' : 'Sides', 'sides', 3, 16));
      if (s.shape !== 'line' && s.shape !== 'arrow') el.append(toggle('Draw from centre', 'center'));
      el.append(select('Line style', brushNames, s.brush, (v) => set('brush', v)));
    } else if (id === 'pick') {
      el.append(select('Sample', [['all', 'All layers'], ['layer', 'This layer']], s.sample, (v) => set('sample', v)),
        toggle('Return to previous tool', 'back'));
    } else if (id === 'hand') {
      el.append(h('div', { class: 'setting-actions' },
        button('Fit', 'fit', () => Stage.fit()), button('Actual size', 'zoom-in', () => Stage.actualSize()),
        button('Rotate left', 'rotate-ccw', () => Stage.rotateBy(-15)), button('Rotate right', 'rotate-cw', () => Stage.rotateBy(15)),
        button('Straighten', 'refresh', () => Stage.rotateBy(-Stage.rot)), button('Mirror', 'flip-h', () => Stage.toggleFlip())));
    }
  },
};

/* ---------- keyboard ---------- */
document.addEventListener('keydown', (e) => {
  const tgt = e.target;
  if ($('#editor').classList.contains('hidden') || !Doc.p) return;
  if ($('.backdrop, .pop, .menu') || e.defaultPrevented) return;
  if (e.key === 'Escape' && Editor.optionsOpen) {
    Editor.toggleOptions(false); Editor.optionsButton.focus(); e.preventDefault(); return;
  }
  if (tgt.closest && tgt.closest('input, textarea, select, [contenteditable], #tool-panel')) return;
  if ((e.key === 'Enter' || e.key === ' ') && tgt.closest && tgt.closest('button')) return;
  const k = e.key, lk = k.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
  if (k === ' ') { if (!Keys.space) { Keys.space = true; Stage.over.style.cursor = 'grab'; } e.preventDefault(); return; }
  if (ctrl) {
    let handled = true;
    if (lk === 'z') { if (e.shiftKey) History.redo(); else History.undo(); }
    else if (lk === 'y') History.redo();
    else if (lk === 'c') Selection.copy();
    else if (lk === 'x') Selection.cut();
    else if (lk === 'a') Selection.all();
    else if (lk === 'd') Doc.duplicateFrame();
    else if (lk === 's') Saver.save().then((saved) => { if (saved) UI.toast('Saved', 900); });
    else if (lk === 'e') Exporter.open();
    else handled = false; // Ctrl+V is handled by the paste event
    if (handled) e.preventDefault();
    return;
  }
  if (e.altKey) return;
  const f = Selection.floating;
  if (f && k.startsWith('Arrow')) {
    const n = e.shiftKey ? 10 : 1;
    Selection.nudge(k === 'ArrowLeft' ? -n : k === 'ArrowRight' ? n : 0, k === 'ArrowUp' ? -n : k === 'ArrowDown' ? n : 0);
    e.preventDefault();
    return;
  }
  const shortcut = e.shiftKey ? 'shift+' + lk : lk;
  const tool = Object.values(Tools.defs).find((t) => t.key === shortcut || t.key === lk);
  if (tool) { Tools.set(tool.id); return; }
  const s = Prefs.tool(Tools.id);
  switch (k) {
    case '[': case ']':
      if (s && 'size' in s) {
        const textTool = Tools.id === 'text';
        s.size = clamp(s.size + (k === ']' ? 2 : -2), textTool ? 6 : 1, textTool ? 600 : 250);
        Prefs.save(); Editor.updateToolSummary(); Stage.dirtyOverlay();
        if (Editor.optionsOpen) OptionsBar.render();
      }
      break;
    case 'Enter': if (f) Selection.commit(); else Player.toggle(); break;
    case 'Escape': if (f) Selection.cancel(); else Tools.cancelActive(); break;
    case ',': case 'ArrowLeft': Player.stop(); Doc.go(Doc.fi - 1); break;
    case '.': case 'ArrowRight': Player.stop(); Doc.go(Doc.fi + 1); break;
    case 'ArrowUp': Doc.go(Doc.fi, Doc.li + 1); break;
    case 'ArrowDown': Doc.go(Doc.fi, Doc.li - 1); break;
    case 'Home': Player.stop(); Doc.go(0); break;
    case 'End': Player.stop(); Doc.go(Doc.p.frames.length - 1); break;
    case 'Delete': case 'Backspace': if (f) Selection.remove(); else Doc.clearFrame(Doc.fi, true); break;
    case '0': Stage.fit(); break;
    case '1': Stage.actualSize(); break;
    case '+': case '=': Stage.zoomAt(Stage.w / 2, Stage.h / 2, 1.25); break;
    case '-': case '_': Stage.zoomAt(Stage.w / 2, Stage.h / 2, 0.8); break;
    case '?': Editor.shortcuts(); break;
    default:
      if (lk === 'n') Doc.addFrame();
      else if (lk === 'o') Timeline.toggleOnion();
      else if (lk === 'm') Stage.toggleFlip();
      else if (lk === 'r') Stage.rotateBy(-Stage.rot);
      else if (lk === 'p') Player.toggle();
      else return;
  }
  e.preventDefault();
});
document.addEventListener('keyup', (e) => {
  if (e.key === ' ') { Keys.space = false; if (Stage.over && Stage.mode !== 'pan') Stage.over.style.cursor = ''; }
});
window.addEventListener('blur', () => { Keys.space = false; if (Selection.clip) Selection.clipStale = true; });

document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('button');
  if (b && e.detail > 0 && !b.closest('.backdrop')) b.blur();
}, true);

/* Paste: a picture from the system clipboard (if copied elsewhere since), otherwise our own copy. */
document.addEventListener('paste', (e) => {
  if ($('#editor').classList.contains('hidden') || !Doc.p || $('.backdrop')) return;
  if (e.target.closest && e.target.closest('input, textarea')) return;
  const items = [...((e.clipboardData && e.clipboardData.items) || [])];
  const img = items.find((i) => i.type.startsWith('image/'));
  if (img && (!Selection.clip || Selection.clipStale)) { e.preventDefault(); Importer.imageFile(img.getAsFile()); return; }
  if (Selection.clip) { e.preventDefault(); Selection.paste(); }
  else if (img) { e.preventDefault(); Importer.imageFile(img.getAsFile()); }
});

/* Drag and drop files onto the window. */
document.addEventListener('dragover', (e) => e.preventDefault());
async function importDroppedFile(e) {
  e.preventDefault();
  const f = e.dataTransfer && e.dataTransfer.files[0];
  if (!f) return;
  const inEditor = !$('#editor').classList.contains('hidden') && Doc.p;
  if (/\.bipa$|^BipaDipa backup.*\.zip$/i.test(f.name)) {
    try { const id = await Exporter.openProjectFile(f); if (!id) return; if (inEditor && !await Editor.close()) return; Editor.open(id); } catch (err) { UI.alert('Could not open that file', err.message); }
    return;
  }
  if (!inEditor) return;
  if (f.type.startsWith('image/')) Importer.imageFile(f);
  else if (f.type.startsWith('audio/')) AudioEngine.addSound(f.name.replace(/\.[^.]+$/, ''), await f.arrayBuffer(), f.type);
  else UI.toast('Use Import for videos and GIFs');
}
document.addEventListener('drop', e => DesktopUpdates.track(importDroppedFile(e)));

/* Save when the tab is hidden; warn if leaving with unsaved work. */
document.addEventListener('visibilitychange', () => { if (document.hidden && Doc.p) Saver.save(); });
window.addEventListener('beforeunload', (e) => {
  if (Doc.p && (Doc.dirty || Saver.busy)) { Saver.save(); e.preventDefault(); e.returnValue = ''; }
});

/* The website copy (iPad): nobody can see the console there, so a problem shows at the bottom for a screenshot. */
if (/^https?:/.test(location.protocol)) {
  let last = 0;
  const tell = (what) => {
    if (!what || /ResizeObserver|abort/i.test(what) || Date.now() - last < 8000) return;
    last = Date.now();
    UI.toast('Problem: ' + String(what).slice(0, 160), 8000);
  };
  window.addEventListener('error', (e) => tell(e.message && e.message + ' (' + String(e.filename || '').split('/').pop() + ':' + e.lineno + ')'));
  window.addEventListener('unhandledrejection', (e) => tell(e.reason && (e.reason.message || e.reason)));
}

/* Shown under "Your animations", so a screenshot tells which copy of the app the iPad runs. Change it with every update. */
const APP_VERSION = '2026-12-23b';
/* ---------- start ---------- */
function boot() {
  try { bootApp(); window.__booted = true; }
  catch (e) { (window.__bootErr || []).push('start: ' + (e && e.stack || e)); throw e; }
}
function bootApp() {
  const missing = ['Icons', 'GIFEncoder', 'ZipKit', 'encodeWAV', 'SFX'].filter((n) => { try { return typeof eval(n) === 'undefined'; } catch (_) { return true; } });
  if (missing.length) console.warn('Missing libraries:', missing.join(', '));
  Prefs.load();
  Editor.applyPrefs();
  $$('[data-icon]').forEach((el) => el.insertAdjacentHTML('afterbegin', (typeof Icons !== 'undefined' && Icons[el.dataset.icon]) || ''));
  if (Tools.defs[Prefs.d.tool] && Prefs.d.tool !== 'none') Tools.id = Prefs.d.tool;
  Stage.init();
  LayersPanel.init();
  Timeline.init();
  Reference.init();
  Pictures.init();
  AnimSync.init();
  Editor.init();
  const firstScreen = DesktopUpdates.start() || Gallery.show();
  const bootstrap = window.BipaUpdates;
  if (bootstrap.register) bootstrap.register(DesktopUpdates, firstScreen);
  Promise.resolve(firstScreen).then(() => Gallery.addExample());
}
/* Every part of the app must have loaded. On the iPad one was missing (Luke, 2026-12-19: "Can't find variable: Render" on
   every animation): a broken saved copy. Then the saved copy is thrown away and the app loads fresh, once; if a part is
   still missing, the problem box (index.html) says which, and the app starts as far as it can. */
const PARTS = ['Icons', 'GIFEncoder', 'ZipKit', 'encodeWAV', 'SFX', 'Prefs', 'Modes', 'DB', 'Doc', 'Render', 'BRUSH_TYPES', 'Joins', 'Fill',
  'Stage', 'Selection', 'Tools', 'Ruler', 'Rig', 'Bones', 'Skel', 'Bind', 'MeshDraw', 'BoneRig', 'Rigger', 'Reference', 'UI', 'ColorPicker',
  'LayersPanel', 'AudioEngine', 'Player', 'Timeline', 'Exporter', 'Importer', 'Pictures', 'Gallery', 'AnimSync', 'DesktopUpdates', 'Inbetween', 'Tween',
  'Looks', 'Characters', 'SideBar', 'MiniBar', 'Mega', 'MegaFx', 'MegaPlus', 'MegaMarkers', 'MegaChannels', 'MegaNetwork', 'MegaTemplates',
  'MegaContour', 'MegaVector', 'MegaDeform', 'MegaCamera', 'MegaPanel', 'Gate', 'Editor'];
async function loadFresh(missing) {
  if (loadFresh.once()) return;
  (window.__bootErr || []).push('Missing parts: ' + missing.join(', '));
  if (window.__showBootProblem) window.__showBootProblem();
  try { boot(); } catch (e) { console.error(e); }
}
/* Throw away every saved copy and reload, at most once in 2 minutes. true = reloading. */
loadFresh.once = () => {
  const key = 'bipadipa-fresh', last = +sessionStorage.getItem(key) || 0;
  if (Date.now() - last < 120000) return false;
  sessionStorage.setItem(key, String(Date.now()));
  (async () => {
    try { for (const k of await caches.keys()) await caches.delete(k); } catch (_) {}
    try { for (const r of (await navigator.serviceWorker?.getRegistrations()) || []) await r.update(); } catch (_) {}
    location.reload();
  })();
  return true;
};
const missingParts = PARTS.filter((n) => { try { return typeof eval(n) === 'undefined'; } catch (_) { return true; } });
if (missingParts.length && /^https?:/.test(location.protocol)) loadFresh(missingParts);
else if (Gate.needed()) Gate.pass().then(boot); else boot(); // the website copy is locked (gate.js)
