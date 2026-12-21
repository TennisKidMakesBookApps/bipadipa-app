'use strict';
/* Layers panel: list (top layer first), visibility, lock, opacity, blend mode, alpha lock, reorder. */
const BLENDS = [['source-over', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'], ['darken', 'Darken'],
  ['lighten', 'Lighten'], ['color-dodge', 'Color dodge'], ['color-burn', 'Color burn'], ['hard-light', 'Hard light'], ['soft-light', 'Soft light'],
  ['difference', 'Difference'], ['exclusion', 'Exclusion'], ['hue', 'Hue'], ['saturation', 'Saturation'], ['color', 'Color'], ['luminosity', 'Luminosity']];

const LayersPanel = {
  open: false,
  init() {
    this.el = $('#layers');
    this.list = h('div', { class: 'lp-list' });
    this.props = h('div', { class: 'lp-props' });
    this.el.append(
      h('div', { class: 'lp-head' }, h('h3', null, 'Layers'),
        h('button', { class: 'btn small lp-add', title: 'Add a layer above this one', onclick: () => { const c = Doc.layer; Doc.addLayer(!!c && c.kind === 'group' && !c.open); } }, icon('plus'), 'New layer'),
        h('button', { class: 'ib', title: 'New group: a folder of layers (for a character, the background...)', onclick: () => this.newGroup() }, icon('folder')),
        h('button', { class: 'ib', title: 'Hide the layers panel', onclick: () => this.toggle(false) }, icon('close'))),
      this.list,
      this.bgRow = h('button', { class: 'lbg', title: 'Background settings', onclick: () => Editor.projectSettings('bg') }, h('i'), h('span', null, 'Background')),
      this.props,
      h('div', { class: 'lp-foot' },
        h('button', { class: 'btn', 'aria-haspopup': 'menu', onclick: (e) => this.actions(e.currentTarget) }, icon('more'), 'Layer actions')),
    );
    const re = () => this.render();
    ['project', 'structure', 'layer'].forEach((t) => Bus.on(t, re));
    // Property controls already display their new values. Keep them mounted during a drag.
    Bus.on('layerprops', () => this.render(true));
    const thumbs = debounce(() => this.drawThumbs(), 120);
    Bus.on('content', thumbs);
    Bus.on('frame', () => { if (!Player.playing) thumbs(); });
  },
  /* remember: keep the choice for next time (false when the editor opens it by itself). */
  toggle(force, remember = true) {
    // The Layers panel is retired: layers are in the timeline at the bottom (drag a layer's name to move it).
    // Its menus (actions, rename, settings, delete) are still used from there.
    this.open = false; remember = false;
    this.el.classList.toggle('hidden', !this.open);
    $('#btn-layers').classList.toggle('on', this.open);
    $('#btn-layers').setAttribute('aria-expanded', String(this.open));
    if (remember) { Prefs.d.layersDrawerOpen = this.open; Prefs.save(); }
    if (this.open) this.render();
  },
  /* A new group with one fresh layer in it, just above the current layer or group, in the same group as it.
     (To make a group inside a group, pick a layer inside it first.) */
  newGroup() {
    const p = Doc.p;
    Doc.change('New group', () => {
      const cur = p.layers[Doc.li], g = Doc.newGroup(Doc.nextLayerName(cur && cur.parent)), l = { ...Doc.newLayer('Sub layer 1'), parent: g.id };
      if (cur && cur.parent) g.parent = cur.parent;
      const at = cur ? p.layers.indexOf(cur) + 1 : p.layers.length;
      p.layers.splice(at, 0, l, g);
      Doc.li = at; // Sub layer 1 is picked, ready to draw on
    });
    UI.toast('New group made. Draw on the layer inside it, add more layers, or move layers in from their menu.', 3600);
  },
  async confirmDelete(l = Doc.layer) {
    const p0 = (g) => Doc.p.layers.filter((x) => Doc.isUnder(x, g));
    if (l.kind === 'group') {
      const n = p0(l).length;
      if (!(await UI.confirm('Delete group?', `"${l.name}"${n ? ' and the ' + n + ' layer' + (n > 1 ? 's' : '') + ' inside it' : ''} will be deleted, with their drawings in every frame. You can undo this. (To keep the layers, use Ungroup instead.)`, 'Delete', true))) return;
      const index = Doc.p?.layers.indexOf(l) ?? -1;
      if (index >= 0) Doc.deleteLayer(index);
      return;
    }
    const used = Doc.p.frames.some((f) => f.cells[l.id] && f.cells[l.id].canvas);
    if (used && !(await UI.confirm('Delete layer?', `"${l.name}" and its drawings in every frame will be deleted. You can undo this.`, 'Delete', true))) return;
    const index = Doc.p?.layers.indexOf(l) ?? -1;
    if (index >= 0) Doc.deleteLayer(index);
  },
  async rename(l) {
    const name = await UI.prompt('Rename layer', l.name);
    if (name && name !== l.name && Doc.p?.layers.includes(l)) Doc.change('Rename layer', () => { l.name = name; });
  },
  actions(anchor, l = Doc.layer) {
    const index = Doc.p.layers.indexOf(l);
    if (index < 0) return;
    const frame = Doc.frame;
    const onLayer = (fn) => () => {
      const i = Doc.p?.layers.indexOf(l) ?? -1;
      if (i >= 0) fn(i);
    };
    UI.menu(anchor, [
      { label: 'Rename layer', icon: 'edit', onClick: onLayer(() => this.rename(l)) },
      { label: 'Layer settings', icon: 'sliders', onClick: onLayer(() => this.settings(l)) },
      l.rig ? { label: 'Pose this character', icon: 'figure', onClick: onLayer((i) => { Doc.go(Doc.fi, i); Tools.set('rig'); Editor.toggleOptions(true); }) } : null,
      ...this.groupItems(l, onLayer),
      '-',
      { label: 'Clear layer in this frame', icon: 'refresh', onClick: onLayer((i) => {
        const fi = Doc.p.frames.indexOf(frame);
        if (fi >= 0) { Doc.go(fi, i); Doc.clearFrame(fi, true); }
      }) },
      { label: 'Delete layer', icon: 'trash', danger: true, disabled: Doc.p.layers.length === 1, onClick: onLayer(() => this.confirmDelete(l)) },
    ]);
  },
  /* Menu items for groups: rig, ungroup, put in / take out. */
  groupItems(l, onLayer) {
    const items = [];
    if (l.kind === 'group') {
      if (BoneRig.is(l.rig)) items.push({ label: 'Open in the Character Rigger', icon: 'edit', onClick: onLayer(() => Rigger.open(l)) });
      else if (!Doc.riggedGroupOf(l)) items.push({ label: 'Rig this group (Character Rigger)', icon: 'figure', disabled: !Doc.partsOf(l).length, onClick: onLayer(() => Rigger.open(l)) });
      // a character: Disassemble = its layers back to separate layers, its bones and poses deleted (Luke, 2026-12-21)
      if (BoneRig.is(l.rig)) items.push({ label: 'Disassemble (separate layers, bones deleted)', icon: 'layers', onClick: onLayer(() => Doc.disassemble(l)) });
      else items.push({ label: l.rig ? 'Ungroup (the rig is removed)' : 'Ungroup', icon: 'layers', onClick: onLayer(() => Doc.ungroup(l)) });
    } else if (l.rig) return items; // an older one-layer character
    const g = Doc.groupOf(l);
    if (g) items.push({ label: `Take out of "${g.name}"`, icon: 'arrow-up', onClick: onLayer(() => Doc.setGroup(l, null)) });
    items.push({ label: 'Put in a new group', icon: 'folder', onClick: onLayer((i) => Doc.groupLayers([i])) });
    // any other group it can go into (not itself, not a group inside it)
    for (const o of Doc.p.layers.filter((x) => x.kind === 'group' && x !== g && x !== l && !Doc.isUnder(x, l)).slice(-6).reverse())
      items.push({ label: `Move into "${o.name}"`, icon: 'folder', onClick: onLayer(() => Doc.setGroup(l, o)) });
    return items;
  },
  /* The name tag of an open group, left of each layer inside it: tap to close the group, hold for its menu. */
  groupTag(g) {
    const t = h('span', { class: 'lgroup-tag', role: 'button', tabindex: '0', title: `In "${g.name}". Tap to close it into one layer (hold for its menu).`,
      onclick: (e) => { e.stopPropagation(); Doc.toggleGroup(g, false); } }, h('span', null, g.name));
    UI.hold(t, () => this.actions(t, g));
    t.addEventListener('contextmenu', (e) => { e.preventDefault(); this.actions(t, g); });
    return t;
  },
  /* New layer: inside an open group you choose: another sub layer there, or a layer on its own. */
  addMenu(anchor) {
    const l = Doc.layer, g = l && (Doc.headless(l) ? l : Doc.tagOf(l));
    if (!g) { Doc.addLayer(); return; }
    UI.menu(anchor, [
      { label: `Sub layer in "${g.name}"`, icon: 'plus', onClick: () => Doc.addLayer() },
      { label: 'Layer on its own (not in a group)', icon: 'layers', onClick: () => { Doc.go(Doc.fi, Doc.p.layers.indexOf(g)); Doc.addLayer(true); } },
    ]);
  },
  /* Tap the grip (the lines on the left): add a layer next to it, or move it somewhere. */
  gripMenu(anchor, l) {
    const g = Doc.groupOf(l), i = Doc.p.layers.indexOf(l);
    const go = (fn) => () => { if (Doc.p.layers.includes(l)) { Doc.go(Doc.fi, Doc.p.layers.indexOf(l)); fn(); } };
    UI.menu(anchor, [
      { label: g ? `Add a sub layer in "${g.name}"` : 'Add a layer above', icon: 'plus', onClick: go(() => Doc.addLayer()) },
      g ? { label: `Add a layer outside "${g.name}"`, icon: 'layers', onClick: go(() => Doc.addLayer(true)) } : null,
      '-',
      { label: 'Move up', icon: 'arrow-up', disabled: i === Doc.p.layers.length - 1, onClick: go(() => Doc.moveLayer(i, i + 1)) },
      { label: 'Move down', icon: 'arrow-down', disabled: i === 0, onClick: go(() => Doc.moveLayer(i, i - 1)) },
      ...this.groupItems(l, (fn) => () => { const j = Doc.p.layers.indexOf(l); if (j >= 0) fn(j); }),
    ]);
  },
  settings(l) {
    const draft = { opacity: l.opacity, blend: l.blend, alphaLock: l.alphaLock, locked: l.locked };
    const set = (key, value) => { draft[key] = value; };
    const body = h('div', { class: 'lp-props layer-settings' }, ...this.propertyControls(draft, set),
      UI.toggle({ label: 'Lock drawing on this layer', value: draft.locked, onChange: (v) => set('locked', v) }));
    UI.modal({ title: l.name, body, buttons: [
      { label: 'Cancel' },
      { label: 'Apply', primary: true, onClick: () => {
        if (!Doc.p?.layers.includes(l) || !Object.keys(draft).some((key) => draft[key] !== l[key])) return;
        Doc.change('Edit layer', () => Object.assign(l, draft));
      } },
    ] });
  },
  render(keepControls = false) {
    if (!this.open || !Doc.p) return;
    const p = Doc.p;
    this.list.textContent = '';
    this.thumbs = [];
    const tw = 56, th = Math.max(18, Math.min(42, Math.round(tw * p.height / p.width)));
    for (let i = p.layers.length - 1; i >= 0; i--) {
      const l = p.layers[i], g = l.parent ? Doc.groupOf(l) : null, depth = Doc.ancestors(l).filter((a) => !Doc.headless(a)).length, char = Doc.riggedGroupOf(l);
      if (Doc.isFolded(l) || Doc.headless(l)) continue;
      const tag = Doc.tagOf(l), under = Doc.layer !== l && l.kind === 'group' && !l.open && Doc.isUnder(Doc.layer, l);
      const c = h('canvas', { class: 'lthumb checker', width: tw * 2, height: th * 2, style: { height: th + 'px' } });
      const kids = l.kind === 'group' ? Doc.childrenOf(l).length : 0;
      const what = l.kind === 'group' ? (BoneRig.is(l.rig) ? 'Character, ' + Doc.partsOf(l).length + ' parts' : (char ? 'Part of ' + char.name + ', ' : 'Group, ') + kids + ' inside')
        : l.rig ? 'Character, ' + l.rig.parts.length + ' parts' : char ? 'Part of ' + char.name : null;
      const meta = [what, l.blend !== 'source-over' ? BLENDS.find((b) => b[0] === l.blend)?.[1] : null, l.opacity < 1 ? Math.round(l.opacity * 100) + '%' : null, l.alphaLock ? 'Alpha lock' : null].filter(Boolean).join(', ');
      // tap picks the layer; tapping the picked layer again opens its menu
      const select = h('button', { class: 'layer-select', 'aria-pressed': String(i === Doc.li), onclick: () => {
        if (performance.now() - (this.swallowAt || 0) < 450) return; // the end of a hold or a drag
        if (i === Doc.li) this.actions(select, l); else Doc.go(Doc.fi, i);
      } },
        c, h('span', { class: 'lname' }, h('b', null, l.name), h('span', { class: 'lmeta' }, tag ? this.groupTag(tag) : null, meta || (l.locked ? 'Locked' : ''))));
      const row = h('div', { class: 'lrow' + (i === Doc.li || under ? ' on' : '') + (l.visible ? '' : ' off') + (g ? ' in-group' : '') + (l.kind === 'group' ? ' is-group' : ''), dataset: { i }, style: depth ? { marginLeft: Math.min(depth, 4) * 14 + 'px' } : null },
        h('span', { class: 'lgrip', title: 'Drag to move this layer up or down', 'aria-hidden': 'true' }, icon('grip')),
        l.kind === 'group' ? h('button', { class: 'lsub-toggle', title: l.open ? 'Close the group' : 'Open the group (show the layers inside)', 'aria-expanded': String(!!l.open),
          onclick: (e) => { e.stopPropagation(); Doc.toggleGroup(l); } }, icon(l.open ? 'chevron-down' : 'chevron-right')) : null,
        select,
        h('button', { class: 'ib', title: l.visible ? 'Hide layer' : 'Show layer', onclick: (e) => { e.stopPropagation(); Doc.layerProp(l, 'visible', !l.visible); } }, icon(l.visible ? 'eye' : 'eye-off')),
        h('button', { class: 'ib' + (l.locked ? ' on' : ''), title: l.locked ? 'Unlock layer' : 'Lock layer', onclick: (e) => { e.stopPropagation(); Doc.layerProp(l, 'locked', !l.locked); } }, icon(l.locked ? 'lock' : 'unlock')),
      );
      select.addEventListener('dblclick', () => this.rename(l));
      select.addEventListener('contextmenu', (e) => { e.preventDefault(); this.actions(select, l); });
      this.dragRow(row, i);
      this.list.append(row);
      this.thumbs.push([c, i]);
    }
    this.bgRow.firstChild.className = p.bg.transparent ? 'checker' : '';
    this.bgRow.firstChild.style.background = p.bg.transparent ? '' : p.bg.color;
    if (!keepControls) this.renderProps();
    this.drawThumbs();
  },
  renderProps() {
    const l = Doc.layer;
    this.props.replaceChildren(...this.propertyControls(l, (key, value) => Doc.layerProp(l, key, value)));
  },
  propertyControls(l, set) {
    const blend = UI.select({ options: BLENDS, value: l.blend, onChange: (v) => set('blend', v) });
    blend.setAttribute('aria-label', 'Layer blend mode');
    return [
      UI.slider({ label: 'Opacity', min: 0, max: 100, value: Math.round(l.opacity * 100), fmt: (v) => v + '%', onInput: (v) => set('opacity', v / 100) }),
      h('div', { class: 'lp-row' },
        blend,
        UI.toggle({ label: 'Alpha lock', value: l.alphaLock, title: 'Only paint where this layer already has drawing', onChange: (v) => set('alphaLock', v) })),
    ];
  },
  drawThumbs() {
    if (!this.open || !Doc.p || !this.thumbs) return;
    const p = Doc.p, f = Doc.frame;
    for (const [c, i] of this.thumbs) {
      const l = p.layers[i];
      if (!l) continue;
      const x = c.getContext('2d');
      x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, c.width, c.height);
      const k = Math.min(c.width / p.width, c.height / p.height);
      x.setTransform(k, 0, 0, k, (c.width - p.width * k) / 2, (c.height - p.height * k) / 2);
      if (l.kind === 'group') Render.drawLayers(x, f, null, l);
      else if (l.rig) Rig.draw(x, l, f);
      else Render.drawCell(x, Doc.shownCell(f, l));
    }
  },
  /* Moving layers: drag a row (mouse) or its grip (finger, Apple Pencil). The row lifts and follows; a line shows
     where it will land, and a label says what it will be part of ("In Layer 2" or "On its own"). Dropping on the
     middle of a closed group puts it inside that group. Tapping the grip opens the grip menu. */
  dragRow(row, i) {
    // while a held row is being dragged, the list must not scroll under the finger
    row.addEventListener('touchmove', (ev) => { if (this.armedRow === row) ev.preventDefault(); }, { passive: false });
    row.addEventListener('pointerdown', (e) => {
      const grip = !!e.target.closest('.lgrip'), onName = !!e.target.closest('.layer-select') && !e.target.closest('.lgroup-tag');
      if (e.button !== 0 || !(grip || onName)) return;
      const l = Doc.p.layers[i], y0 = e.clientY, touch = e.pointerType !== 'mouse';
      let dragging = false, drop = null, label = null, line = null;
      // a finger or the Pencil on the name: hold still a moment, then drag (a quick swipe still scrolls the list)
      let armed = grip || !touch, held = false;
      const holdTimer = armed ? 0 : setTimeout(() => {
        armed = held = true; this.armedRow = row; row.classList.add('armed');
        try { navigator.vibrate && navigator.vibrate(8); } catch (_) {}
      }, 280);
      const list = this.list, rows = $$('.lrow', list).filter((r) => r !== row);
      const lay = (r) => Doc.p.layers[+r.dataset.i];
      const where = (y) => {
        // over the middle of a closed group: into it
        for (const r of rows) {
          const b = r.getBoundingClientRect(), x = lay(r);
          if (x.kind === 'group' && !x.open && y > b.top + b.height * 0.25 && y < b.bottom - b.height * 0.25 && x !== l && !Doc.isUnder(x, l))
            return { into: x, row: r };
        }
        // over the middle of a row: just above it, in the same group as it
        for (let k = 0; k < rows.length; k++) {
          const b = rows[k].getBoundingClientRect();
          if (y > b.top + b.height * 0.25 && y < b.bottom - b.height * 0.25) { const x = lay(rows[k]); return { k, below: x, over: rows[k - 1] ? lay(rows[k - 1]) : null, parentId: x.parent || null }; }
        }
        // in the gap between two rows: in their group if both are in it; at a group's edge: outside it
        let k = rows.findIndex((r) => { const b = r.getBoundingClientRect(); return y < b.top + b.height / 2; });
        if (k < 0) k = rows.length;
        const below = rows[k] ? lay(rows[k]) : null, over = rows[k - 1] ? lay(rows[k - 1]) : null;
        const pb = below ? below.parent || null : null, po = over ? over.parent || null : null;
        const depthOf = (id) => { const g = id && Doc.p.layers.find((x) => x.id === id); return g ? Doc.depth(g) + 1 : 0; };
        const parentId = pb === po ? pb : depthOf(pb) < depthOf(po) ? pb : po; // (past either end of the list: outside)
        return { k, below, over, parentId };
      };
      const show = (y) => {
        drop = where(y);
        rows.forEach((r) => r.classList.remove('drop-into'));
        if (drop.into) { drop.row.classList.add('drop-into'); line.style.display = 'none'; }
        else {
          const lb = list.getBoundingClientRect(), r = rows[drop.k] || rows[drop.k - 1];
          const b = r ? r.getBoundingClientRect() : lb, ty = rows[drop.k] ? b.top - 3 : b.bottom + 1;
          line.style.display = ''; line.style.top = (ty - lb.top + list.scrollTop) + 'px';
        }
        const g = drop.into || (drop.parentId && Doc.p.layers.find((x) => x.id === drop.parentId));
        label.textContent = g ? 'In ' + g.name : 'On its own';
        label.classList.toggle('alone', !g);
      };
      const mv = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        if (!armed) { if (Math.abs(ev.clientY - y0) > 8) quit(); return; } // a swipe: let the list scroll
        if (!dragging && Math.abs(ev.clientY - y0) > (held ? 2 : grip ? 4 : 6)) {
          dragging = true; try { row.setPointerCapture(ev.pointerId); } catch (_) {} row.classList.add('lifted');
          line = h('div', { class: 'ldrop-line' }); list.append(line);
          label = h('span', { class: 'ldrop-label' }); row.append(label);
        }
        if (!dragging) return;
        ev.preventDefault();
        row.style.transform = `translateY(${ev.clientY - y0}px) scale(1.02)`;
        // near the top or bottom edge: scroll the list
        const lb = list.getBoundingClientRect();
        if (ev.clientY < lb.top + 30) list.scrollTop -= 8; else if (ev.clientY > lb.bottom - 30) list.scrollTop += 8;
        show(ev.clientY);
      };
      const quit = () => {
        clearTimeout(holdTimer); this.armedRow = null; row.classList.remove('armed');
        document.removeEventListener('pointermove', mv); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', up);
      };
      const up = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        quit();
        if (held || dragging) this.swallowAt = performance.now();
        if (!dragging) {
          if (ev.type !== 'pointerup') return;
          if (grip) this.gripMenu(row.querySelector('.lgrip'), l);
          else if (held) { Doc.go(Doc.fi, Doc.p.layers.indexOf(l)); this.actions(row.querySelector('.layer-select') || row, l); } // held without moving: its menu
          return;
        }
        rows.forEach((r) => r.classList.remove('drop-into'));
        line && line.remove(); label && label.remove();
        row.classList.remove('lifted'); row.style.transform = '';
        if (ev.type !== 'pointerup' || !drop) return;
        if (drop.into) { Doc.placeLayer(l, drop.into.id, null); UI.toast('Moved into ' + drop.into.name); return; }
        // the layer goes just above the row under the line (or at the bottom: just below the row over it)
        if (drop.below) Doc.placeLayer(l, drop.parentId, drop.below);
        else if (drop.over) Doc.placeLayer(l, drop.parentId, null, drop.over); // below the last row
      };
      document.addEventListener('pointermove', mv, { passive: false }); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', up);
    });
  },
};
