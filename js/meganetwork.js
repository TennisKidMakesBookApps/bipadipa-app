'use strict';

// The scene graph reads the same bottom-first layer list that Render.drawLayers composites.
// Connections are edited through the document so the stage, saved project and undo agree.
const MegaNetwork = {
  open() {
    if (!Mega.on() || !Doc.p || this.dialog) return;
    Player.stop();
    if (MegaPanel.undo) MegaPanel.undo.flush();
    const project = Doc.p;
    let selected = (Mega.target() || {}).id || '';
    const board = h('div', { class: 'mn-board', tabindex: 0, 'aria-label': 'Scrollable scene graph' });
    const inspector = h('section', { class: 'mn-inspector', 'aria-label': 'Node settings' });
    const jump = h('select', { 'aria-label': 'Find a node', onchange: () => select(jump.value, true) });
    const undo = h('button', { class: 'btn small', title: 'Undo', 'aria-label': 'Undo', onclick: () => History.undo() }, icon('undo'));
    const redo = h('button', { class: 'btn small', title: 'Redo', 'aria-label': 'Redo', onclick: () => History.redo() }, icon('redo'));
    const preview = h('canvas', { 'aria-label': 'Composite preview of the current frame' });
    const previewBox = h('figure', { class: 'mn-preview' }, preview, h('figcaption', null));
    let previewRev = '', nodes = new Map(), raf = 0;

    const select = (id, center = false) => {
      if (id !== selected) inspector.scrollTop = 0;
      selected = id;
      render();
      const node = nodes.get(id);
      if (center && node) {
        board.scrollLeft = node.offsetLeft + node.offsetWidth / 2 - board.clientWidth / 2;
        board.scrollTop = node.offsetTop + node.offsetHeight / 2 - board.clientHeight / 2;
      }
    };
    const render = () => {
      if (!this.dialog) return;
      if (project !== Doc.p || !Mega.on()) { this.dialog.close(); return; }
      const layers = project.layers;
      if (selected && !layers.some(l => l.id === selected)) selected = '';
      const chosen = layers.find(l => l.id === selected);
      const active = document.activeElement;
      const focusKey = active && active.dataset.mnFocus;
      const oldTop = inspector.scrollTop;
      jump.replaceChildren(h('option', { value: '' }, 'Composite output'),
        ...layers.slice().reverse().map(l => h('option', { value: l.id }, l.name)));
      jump.value = selected;
      undo.disabled = !History.undos.length; redo.disabled = !History.redos.length;
      nodes = this.graph(board, selected, select);
      const revision = [Doc.rev, project.width, project.height, Doc.frame.id, Doc.frame.v].join('/');
      if (previewRev !== revision) {
        const s = Math.min(250 / project.width, 115 / project.height);
        preview.width = Math.max(1, Math.round(project.width * s));
        preview.height = Math.max(1, Math.round(project.height * s));
        Render.frame(Doc.frame, { canvas: preview });
        previewBox.lastChild.textContent = 'Output · Frame ' + (Doc.fi + 1);
        previewRev = revision;
      }
      inspector.replaceChildren(previewBox, ...this.details(chosen, select));
      inspector.scrollTop = oldTop;
      if (focusKey && !active.isConnected) {
        const next = Array.from(this.dialog.el.querySelectorAll('[data-mn-focus]')).find(el => el.dataset.mnFocus === focusKey);
        if (next) next.focus({ preventScroll: true });
      }
    };
    const refresh = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); };
    if (!this.listening) {
      this.listening = true;
      for (const event of ['structure', 'project', 'layerprops', 'frame', 'history', 'content']) {
        Bus.on(event, () => { if (this.refresh) this.refresh(); });
      }
    }
    this.refresh = refresh;
    const watch = new MutationObserver(() => { if (!Mega.on()) this.dialog?.close(); });
    watch.observe($('#editor'), { attributes: true, attributeFilter: ['class'] });
    const body = h('div', { class: 'mn-workspace' },
      h('div', { class: 'mn-tools' }, h('label', null, 'Find node', jump), undo, redo),
      h('div', { class: 'mn-columns' }, board, inspector),
      h('div', { class: 'mn-legend' }, h('span', null, h('i'), 'Composite connection'), h('span', null, h('i', { class: 'mn-mask-key' }), 'Mask input')));
    this.dialog = UI.modal({ title: 'Scene graph', cls: 'mn-dialog', body, onClose: () => {
      watch.disconnect(); cancelAnimationFrame(raf); this.refresh = null; this.dialog = null;
    } });
    body.addEventListener('keydown', e => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'z' || k === 'y') {
        e.preventDefault();
        if (k === 'y' || e.shiftKey) History.redo(); else History.undo();
      }
    });
    select(selected, true);
  },

  // The nearest lower sibling provides the matte, including a group at that level.
  below(layer) {
    const layers = Doc.p.layers;
    for (let i = layers.indexOf(layer) - 1; i >= 0; i--) if (layers[i].parent === layer.parent) return layers[i];
    return null;
  },
  graph(board, selected, select) {
    const width = 138, height = 48, stepX = 182, stepY = 68, pad = 32;
    const children = new Map(), nodes = new Map();
    for (const l of Doc.p.layers.slice().reverse()) {
      const parent = l.parent || '';
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(l);
    }
    let rows = 0, depth = 0;
    function place(id, layer, level) {
      depth = Math.max(depth, level);
      const kids = (children.get(id) || []).map(l => place(l.id, l, level + 1));
      const row = kids.length ? (kids[0].row + kids[kids.length - 1].row) / 2 : rows++;
      const n = { id, layer, level, row, kids };
      nodes.set(id, n);
      return n;
    }
    place('', null, 0);
    const w = depth * stepX + width + pad * 2, hh = (rows - 1) * stepY + height + pad * 2;
    const graph = h('div', { class: 'mn-graph', style: { width: w + 'px', height: hh + 'px' } });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', w); svg.setAttribute('height', hh); svg.setAttribute('aria-hidden', 'true');
    graph.append(svg);
    function wire(d, cls) {
      const path = document.createElementNS(svg.namespaceURI, 'path');
      path.setAttribute('d', d); path.setAttribute('class', cls); svg.append(path);
    }
    const controls = new Map();
    for (const n of nodes.values()) {
      n.x = pad + (depth - n.level) * stepX;
      n.y = pad + n.row * stepY;
      const l = n.layer, group = l && l.kind === 'group';
      const name = l ? l.name : 'Composite output';
      const type = !l ? 'Output' : l.rig ? 'Character' : group ? 'Group' : 'Drawing';
      const hidden = l && (!l.visible || Doc.ancestors(l).some(g => !g.visible));
      const active = n.id === selected;
      const control = h('button', { type: 'button',
        class: 'mn-node' + (group ? ' mn-group' : '') + (!l ? ' mn-output' : '') + (hidden ? ' mn-hidden' : ''),
        style: { left: n.x + 'px', top: n.y + 'px', width: width + 'px', height: height + 'px' },
        title: type + ' · ' + name, 'aria-label': type + ' · ' + name, 'aria-pressed': String(active),
        dataset: { mnFocus: 'node-' + n.id }, onclick: () => select(n.id) },
        h('span', { class: 'mn-port' }), h('small', null, type + (hidden ? ' · hidden' : '')), h('b', null, name));
      graph.append(control); controls.set(n.id, control);
    }
    for (const n of nodes.values()) {
      for (const child of n.kids) {
        const x1 = child.x + width, x2 = n.x, mid = (x1 + x2) / 2, y1 = child.y + height / 2, y2 = n.y + height / 2;
        wire(`M${x1} ${y1} C${mid} ${y1},${mid} ${y2},${x2} ${y2}`,
          n.id === selected || child.id === selected ? 'mn-line mn-active' : 'mn-line');
      }
      if (!n.layer || !n.layer.fx?.mask?.on || !this.canUseEffects(n.layer)) continue;
      const src = this.below(n.layer), source = src && nodes.get(src.id);
      if (source) {
        const x = n.x, a = source.y + height / 2, b = n.y + height / 2, left = x - 26;
        wire(`M${x} ${a} C${left} ${a},${left} ${a},${left} ${(a+b)/2} S${left} ${b},${x} ${b}`, 'mn-matte');
      }
    }
    board.replaceChildren(graph);
    return controls;
  },
  canUseEffects(layer) {
    return !Doc.isGroup(layer) && !layer.rig && !Doc.ancestors(layer).some(g => g.rig && !Rig.flat(g));
  },
  details(l, select) {
    const heading = h('h3', null, l ? l.name : 'Composite output');
    if (!l) {
      const roots = Doc.p.layers.filter(row => !row.parent).reverse();
      return [heading, h('p', { class: 'mn-note' }, 'Layers feeding the final image, front to back.'),
        ...roots.map(row => h('button', { class: 'btn mn-input', onclick: () => select(row.id, true) }, row.name))];
    }
    const field = (name, input) => h('label', { class: 'mn-field' }, h('span', null, name), input);
    const option = (value, label) => h('option', { value }, label);
    function choices(name, list, current, change) {
      const sel = h('select', { dataset: { mnFocus: name }, onchange: () => change(sel.value) }, list);
      sel.value = current; return field(name, sel);
    }
    const section = (name, ...items) => h('section', { class: 'mn-settings' }, h('h4', null, name), items);
    function toggle(label, checked, change) {
      return h('label', { class: 'mn-switch' }, h('input', { type: 'checkbox', checked, dataset: { mnFocus: label },
        onchange: e => change(e.target.checked) }), h('span', null, label));
    }
    const visibility = toggle('Visible', l.visible, visible => Doc.change(visible ? 'Show layer' : 'Hide layer', () => { l.visible = visible; }));
    const currentParent = Doc.groupOf(l), all = Doc.p.layers;
    const location = [heading, visibility];
    if (l.rig || Doc.riggedGroupOf(l)) {
      location.push(h('p', { class: 'mn-note' }, 'Character hierarchy · ' + (currentParent?.name || 'Scene root')));
    } else {
      const dests = all.filter(g => g.kind === 'group' && g !== l && !g.rig && !Doc.riggedGroupOf(g) && !Doc.isUnder(g, l));
      const groups = [option(currentParent ? '@out' : '', currentParent ?
        'Move out to ' + (Doc.groupOf(currentParent)?.name || 'scene root') : 'Scene root'),
        ...dests.map(g => option(g.id, g.name))];
      location.push(choices('Parent group', groups, currentParent?.id || '', id => {
        if (id === '@out') Doc.setGroup(l, null);
        else if (id && id !== currentParent?.id) Doc.setGroup(l, all.find(g => g.id === id));
      }));
      location.push(h('button', { class: 'btn small mn-group-action', dataset: { mnFocus: 'create-group' },
        onclick: () => Doc.groupLayers([all.indexOf(l)]) }, icon('folder'), 'Put in new group'));
    }
    if (!this.canUseEffects(l)) return location;
    const fx = l.fx || {};
    function editEffect(key, patch, label) {
      Doc.change(label, () => {
        l.fx = { ...l.fx, [key]: { ...MegaFx.FX[key].d, ...l.fx?.[key], ...patch } };
      });
    }
    const below = this.below(l), siblings = all.filter(row => row !== l && row.parent === l.parent).reverse();
    const mask = fx.mask || {};
    const mode = choices('Mask', [option('off', 'Off'), option('in', 'Keep inside'), option('out', 'Keep outside')],
      !mask.on ? 'off' : mask.invert ? 'out' : 'in', value => editEffect('mask', { on: value !== 'off', invert: value === 'out' }, 'Change matte'));
    const matte = [mode];
    if (siblings.length) {
      const options = siblings.map(row => option(row.id, row.name));
      if (!below) options.unshift(h('option', { disabled: true, value: '' }, 'Choose a layer'));
      matte.push(choices('Layer directly below', options, below?.id || '', id => {
        const source = all.find(row => row.id === id);
        if (!source || source === below) return;
        const from = all.indexOf(l), index = all.indexOf(source);
        Doc.moveLayer(from, index + (from > index ? 1 : 0));
      }), h('p', { class: 'mn-note' }, 'Choosing a source moves this drawing directly above it in the layer stack.'));
    } else {
      matte.push(h('p', { class: 'mn-note' }, 'A mask takes its shape from the layer directly below in the same group. Add a second layer to use it.'));
    }
    const effects = Object.keys(MegaFx.FX).filter(k => k !== 'mask').map(k => toggle(MegaFx.FX[k].name, !!fx[k]?.on,
      on => editEffect(k, { on }, (on ? 'Enable ' : 'Disable ') + MegaFx.FX[k].name)));
    return [...location, section('Matte connection', ...matte), section('Layer effects', ...effects)];
  },
};
