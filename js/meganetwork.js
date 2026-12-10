'use strict';

/* Layer outputs can drive other layers' pegs or mattes independently of their
   compositing order. Wires are saved as layer IDs and replaced for snapshot undo. */
const MegaNetwork = {
  input(layer, kind) {
    const id = layer.megaInputs?.[kind];
    return id ? Doc.p.layers.find(row => row.id === id) || null : null;
  },
  below(layer) {
    const layers = Doc.p.layers;
    for (let i = layers.indexOf(layer) - 1; i >= 0; i--) if (layers[i].parent === layer.parent) return layers[i];
    return null;
  },
  canUsePegs(layer) {
    return !!layer && !Doc.riggedGroupOf(layer);
  },
  canUseEffects(layer) {
    return !!layer && !Doc.isGroup(layer) && !layer.rig &&
      !Doc.ancestors(layer).some(group => group.rig && !Rig.flat(group));
  },
  dependencies(layer, kind) {
    const source = this.input(layer, kind);
    if (kind === 'peg') return [Doc.groupOf(layer), source].filter(Boolean);
    if (Doc.isGroup(layer)) return Doc.childrenOf(layer);
    if (source) return [source];
    // Legacy mattes use the raw cell of a drawing, but composite the contents of a group.
    if (!layer.megaInputs?.matte && layer.fx?.mask?.on) {
      const below = this.below(layer);
      if (Doc.isGroup(below)) return [below];
    }
    return [];
  },
  reaches(from, to, kind) {
    const pending = [from], seen = new Set();
    while (pending.length) {
      const layer = pending.pop();
      if (layer === to) return true;
      if (!layer || seen.has(layer)) continue;
      seen.add(layer);
      pending.push(...this.dependencies(layer, kind));
    }
    return false;
  },
  accepts(target, kind) {
    return this.canUsePegs(target) && (kind === 'peg' || this.canUseEffects(target));
  },
  canWire(source, target, kind) {
    return this.accepts(source, kind) && this.accepts(target, kind) &&
      !this.reaches(source, target, kind);
  },
  socketSource(target, kind) {
    const source = this.input(target, kind);
    return this.canWire(source, target, kind) ? source : null;
  },
  setWire(target, kind, source) {
    if (!Mega.on() || !['peg', 'matte'].includes(kind) || !Doc.p?.layers.includes(target)) return false;
    if (source && (!Doc.p.layers.includes(source) || !this.canWire(source, target, kind))) {
      UI.toast('That connection would feed a node back into itself');
      return false;
    }
    const previous = target.megaInputs?.[kind];
    if (previous === source?.id && (kind !== 'matte' || !source || target.fx?.mask?.on)) return true;
    MegaPanel.undo?.flush();
    Doc.change(source ? (kind === 'peg' ? 'Connect peg' : 'Connect matte') : 'Disconnect ' + kind, () => {
      const inputs = { ...target.megaInputs };
      if (source) inputs[kind] = source.id;
      else delete inputs[kind];
      if (Object.keys(inputs).length) target.megaInputs = inputs;
      else delete target.megaInputs;
      if (kind === 'matte' && source && !target.fx?.mask?.on) {
        target.fx = { ...target.fx, mask: { ...MegaFx.FX.mask.d, ...target.fx?.mask, on: true } };
      }
    });
    return true;
  },

  pegChain(layer) {
    const ancestors = Doc.ancestors(layer).reverse();
    if (!layer.megaInputs?.peg && !ancestors.some(group => group.megaInputs?.peg)) return [...ancestors, layer];
    const order = [], seen = new Set();
    const visit = row => {
      if (!row || seen.has(row)) return;
      seen.add(row);
      visit(Doc.groupOf(row));
      visit(this.socketSource(row, 'peg'));
      order.push(row);
    };
    visit(layer);
    return order;
  },
  // Paint the linked drawing's final alpha in the receiving layer's local coordinates.
  drawMatte(src, target, frame, fi, mask, opts = {}) {
    const x = src.getContext('2d');
    const stack = opts.matteStack || [];
    const source = this.socketSource(target, 'matte');
    if (!source || stack.includes(target)) {
      if (!mask.invert) x.clearRect(0, 0, src.width, src.height);
      return;
    }
    const B = MegaFx.take(), bx = B.getContext('2d');
    try {
      const inverse = Mega.matrix(target, fi, opts.cam)?.inverse();
      if (inverse) bx.setTransform(inverse.a, inverse.b, inverse.c, inverse.d, inverse.e, inverse.f);
      // "Only" keeps the output available as a matte even when the source's visibility is off.
      Render.drawLayers(bx, frame, opts.live, source, { fi, cam: opts.cam, matteRoot: source, matteStack: [...stack, target] });
      x.save();
      x.globalCompositeOperation = mask.invert ? 'destination-out' : 'destination-in';
      x.drawImage(B, 0, 0);
      x.restore();
    } finally {
      MegaFx.give(B);
    }
  },

  listen() {
    if (this.listening) return;
    this.listening = true;
    const refresh = () => {
      if (!Mega.on() || !Doc.p) { this.dialog?.close(); this.dockView?.stop(); return; }
      if (Player.playing) return;
      for (const view of [this.modalView, this.dockView]) if (view?.body.isConnected) view.refresh();
    };
    for (const event of ['structure', 'project', 'layerprops', 'frame', 'history', 'content', 'play']) Bus.on(event, refresh);
    new MutationObserver(refresh).observe($('#editor'), { attributes: true, attributeFilter: ['class'] });
  },
  dock() {
    this.listen();
    if (!this.dockView) this.dockView = this.workspace(true);
    this.dockView.refresh();
    return this.dockView.body;
  },
  open() {
    if (!Mega.on() || !Doc.p || this.dialog) return;
    Player.stop();
    MegaPanel.undo?.flush();
    this.listen();
    if (!this.modalView) this.modalView = this.workspace(false);
    const view = this.modalView;
    this.dialog = UI.modal({ title: 'Scene graph', cls: 'mn-dialog', body: view.body, onClose: () => {
      view.stop(); this.dialog = null;
    } });
    view.select(Mega.target()?.id || '', true);
  },
  workspace(docked) {
    let project = null, selected = '', output = '', previewRev = '', graphNodes = new Map(), raf = 0;
    let activePointer = null, deferred = false;
    const board = h('div', { class: 'mn-board', tabindex: 0, 'aria-label': 'Scrollable node graph' });
    const pan = UI.dragScroll(board);
    const inspector = h('section', { class: 'mn-inspector', 'aria-label': 'Node settings' });
    const jump = h('select', { 'aria-label': 'Find a node', onchange: () => select(jump.value, true) });
    const undo = h('button', { class: 'btn small', title: 'Undo', 'aria-label': 'Undo', onclick: () => History.undo() }, icon('undo'));
    const redo = h('button', { class: 'btn small', title: 'Redo', 'aria-label': 'Redo', onclick: () => History.redo() }, icon('redo'));
    const preview = h('canvas', { 'aria-label': 'Composite preview of the current frame' });
    const previewBox = h('figure', { class: 'mn-preview' }, preview, h('figcaption'));
    const status = h('p', { class: 'mn-prompt', role: 'status' });
    const cancel = h('button', { class: 'btn small', onclick: () => { output = ''; render(); } }, 'Cancel wire');
    const body = h('div', { class: 'mn-workspace' + (docked ? ' mn-docked' : '') },
      h('div', { class: 'mn-tools' }, h('label', null, 'Find node', jump),
        docked ? h('button', { class: 'btn small', onclick: () => this.open() }, 'Expand') : [undo, redo]),
      h('div', { class: 'mn-status' }, status, cancel),
      h('div', { class: 'mn-columns' }, board, inspector),
      h('div', { class: 'mn-legend' },
        h('span', null, h('i'), 'Composite'), h('span', null, h('i', { class: 'mn-peg-key' }), 'Peg'),
        h('span', null, h('i', { class: 'mn-mask-key' }), 'Matte')));
    const select = (id, center = false) => {
      if (id !== selected) inspector.scrollTop = 0;
      selected = id;
      render();
      const node = graphNodes.get(selected);
      if (center && node) {
        board.scrollLeft = node.offsetLeft + node.offsetWidth / 2 - board.clientWidth / 2;
        board.scrollTop = node.offsetTop + node.offsetHeight / 2 - board.clientHeight / 2;
      }
    };
    const chooseOutput = layer => {
      output = output === layer.id ? '' : layer.id;
      select(layer.id);
    };
    const chooseInput = (layer, kind) => {
      if (!output) { select(layer.id); return; }
      const source = project.layers.find(row => row.id === output);
      if (source && this.setWire(layer, kind, source)) {
        output = '';
        select(layer.id);
      }
    };
    const render = () => {
      if (!Mega.on() || !Doc.p || !body.isConnected) return;
      if (project !== Doc.p) {
        project = Doc.p; selected = Mega.target()?.id || ''; output = ''; previewRev = '';
      }
      const layers = project.layers;
      const chosen = layers.find(layer => layer.id === selected);
      const source = layers.find(layer => layer.id === output);
      if (!chosen) selected = '';
      if (!source) output = '';
      const active = document.activeElement, focusKey = active?.dataset.mnFocus;
      const oldTop = inspector.scrollTop, oldX = board.scrollLeft, oldY = board.scrollTop;
      jump.replaceChildren(h('option', { value: '' }, 'Composite output'),
        ...layers.slice().reverse().map(layer => h('option', { value: layer.id }, layer.name)));
      jump.value = selected;
      undo.disabled = !History.undos.length; redo.disabled = !History.redos.length;
      status.textContent = source ? 'From ' + source.name + ' • tap a Peg or Matte input' : 'Tap Out on a node to start a wire.';
      cancel.hidden = !source;
      graphNodes = this.graph(board, { selected, source, select, chooseOutput, chooseInput });
      board.scrollLeft = oldX; board.scrollTop = oldY;
      if (!docked) {
        const revision = [Doc.rev, project.width, project.height, Doc.frame.id, Doc.frame.v].join('/');
        if (previewRev !== revision) {
          const scale = Math.min(250 / project.width, 115 / project.height);
          preview.width = Math.max(1, Math.round(project.width * scale));
          preview.height = Math.max(1, Math.round(project.height * scale));
          Render.frame(Doc.frame, { canvas: preview });
          previewBox.lastChild.textContent = 'Output • Frame ' + (Doc.fi + 1);
          previewRev = revision;
        }
      }
      inspector.replaceChildren(...(!docked ? [previewBox] : []), ...this.details(chosen, select));
      inspector.scrollTop = oldTop;
      if (focusKey && !active.isConnected) {
        const next = Array.from(body.querySelectorAll('[data-mn-focus]')).find(el => el.dataset.mnFocus === focusKey);
        next?.focus({ preventScroll: true });
      }
    };
    const refresh = () => {
      if (activePointer !== null) { deferred = true; return; }
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        if (activePointer !== null) deferred = true;
        else render();
      });
    };
    body.addEventListener('pointerdown', e => { if (e.isPrimary) activePointer = e.pointerId; }, true);
    const release = e => {
      if (e.pointerId !== activePointer) return;
      activePointer = null;
      if (deferred) { deferred = false; refresh(); }
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    body.addEventListener('keydown', e => {
      if (docked || !(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'z' || key === 'y') {
        e.preventDefault(); e.stopPropagation();
        if (key === 'y' || e.shiftKey) History.redo(); else History.undo();
      }
    });
    return {
      body, select, refresh,
      stop() { cancelAnimationFrame(raf); raf = 0; output = ''; activePointer = null; deferred = false; pan.stop(); },
    };
  },

  graph(board, { selected, source, select, chooseOutput, chooseInput }) {
    const width = 165, height = 100, stepX = 245, stepY = 125, pad = 34;
    const children = new Map(), nodes = new Map();
    for (const layer of Doc.p.layers.slice().reverse()) {
      const parent = layer.parent || '';
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(layer);
    }
    let rows = 0, depth = 0;
    function place(id, layer, level) {
      depth = Math.max(depth, level);
      const kids = (children.get(id) || []).map(row => place(row.id, row, level + 1));
      const row = kids.length ? (kids[0].row + kids[kids.length - 1].row) / 2 : rows++;
      nodes.set(id, { id, layer, level, row, kids });
      return nodes.get(id);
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
    for (const node of nodes.values()) {
      node.x = pad + (depth - node.level) * stepX;
      node.y = pad + node.row * stepY;
      const layer = node.layer, group = Doc.isGroup(layer);
      const name = layer ? layer.name : 'Composite output';
      const type = !layer ? 'Output' : layer.rig ? 'Character' : group ? 'Group' : 'Drawing';
      const hidden = layer && (!layer.visible || Doc.ancestors(layer).some(g => !g.visible));
      const active = node.id === selected;
      const control = h('article', {
        class: 'mn-node' + (group ? ' mn-group' : '') + (!layer ? ' mn-output' : '') +
          (hidden ? ' mn-hidden' : '') + (active ? ' mn-selected' : ''),
        style: { left: node.x + 'px', top: node.y + 'px', width: width + 'px' },
      }, h('button', { type: 'button', class: 'mn-node-label', 'aria-label': type + ' ' + name,
        'aria-pressed': String(active), dataset: { mnFocus: 'node-' + node.id }, onclick: () => select(node.id) },
        h('small', null, type + (layer?.peg ? ' • keyed peg' : '') + (hidden ? ' • hidden' : '')), h('b', null, name)));
      if (layer) {
        const port = (kind, label) => {
          const eligible = source && this.canWire(source, layer, kind);
          const name = label + ' input for ' + layer.name;
          return h('button', {
            type: 'button', class: 'mn-socket mn-' + kind + '-socket' + (eligible ? ' mn-ready' : ''),
            disabled: !this.accepts(layer, kind) || (!!source && !eligible),
            'aria-label': name, title: name, dataset: { mnFocus: kind + '-' + node.id },
            onclick: () => chooseInput(layer, kind),
          }, label);
        };
        control.append(h('div', { class: 'mn-ports' }, port('peg', 'Peg'), port('matte', 'Matte'),
          h('button', { type: 'button', class: 'mn-socket mn-out-socket', 'aria-label': 'Output from ' + name,
            disabled: !this.canUsePegs(layer),
            'aria-pressed': String(source === layer), dataset: { mnFocus: 'out-' + node.id },
            onclick: () => chooseOutput(layer) }, 'Out')));
      }
      graph.append(control); controls.set(node.id, control);
    }
    for (const node of nodes.values()) {
      for (const child of node.kids) {
        const x1 = child.x + width, x2 = node.x, mid = (x1 + x2) / 2;
        const y1 = child.y + 25, y2 = node.y + 25;
        wire(`M${x1} ${y1} C${mid} ${y1},${mid} ${y2},${x2} ${y2}`,
          node.id === selected || child.id === selected ? 'mn-line mn-active' : 'mn-line');
      }
      const layer = node.layer;
      if (!layer) continue;
      for (const kind of ['peg', 'matte']) {
        if (kind === 'matte' && !this.canUseEffects(layer)) continue;
        const explicit = !!layer.megaInputs?.[kind];
        const linked = explicit ? this.socketSource(layer, kind) : kind === 'matte' && layer.fx?.mask?.on && this.below(layer);
        const from = linked && nodes.get(linked.id);
        if (!from) continue;
        const x1 = from.x + width * 5 / 6, x2 = node.x + width * (kind === 'peg' ? 1 : 3) / 6;
        const y1 = from.y + height - 7, y2 = node.y + height - 7;
        const gap = Math.max(60, Math.abs(x1 - x2) * 0.6);
        const bend = y2 >= y1 ? 28 : 54;
        wire(`M${x1} ${y1} C${x1 + gap} ${y1 + bend},${x2 - gap} ${y2 + bend},${x2} ${y2}`,
          'mn-' + kind + (!explicit || (kind === 'matte' && !layer.fx?.mask?.on) ? ' mn-muted-wire' : ''));
      }
    }
    board.replaceChildren(graph);
    return controls;
  },

  details(layer, select) {
    const heading = h('h3', null, layer ? layer.name : 'Composite output');
    const all = Doc.p.layers;
    if (!layer) return [heading, h('p', { class: 'mn-note' }, 'Layers feeding the final image, front to back.'),
      ...all.filter(row => !row.parent).reverse().map(row =>
        h('button', { class: 'btn mn-input', onclick: () => select(row.id, true) }, row.name))];
    const field = (name, input) => h('label', { class: 'mn-field' }, h('span', null, name), input);
    const option = (value, label) => h('option', { value }, label);
    function choices(name, list, current, change) {
      const sel = h('select', { dataset: { mnFocus: name }, onchange: () => change(sel.value) }, list);
      sel.value = current;
      return field(name, sel);
    }
    const section = (name, ...items) => h('section', { class: 'mn-settings' }, h('h4', null, name), items);
    function toggle(label, checked, change) {
      return h('label', { class: 'mn-switch' }, h('input', { type: 'checkbox', checked, dataset: { mnFocus: label },
        onchange: e => change(e.target.checked) }), h('span', null, label));
    }
    const input = (kind, name, fallback) => {
      const current = layer.megaInputs?.[kind] || '';
      const valid = all.slice().reverse().filter(row => this.canWire(row, layer, kind));
      const options = [option('', fallback), ...valid.map(row => option(row.id, row.name))];
      if (current && !valid.some(row => row.id === current)) options.push(option(current, 'Source unavailable'));
      return choices(name, options, current, id => this.setWire(layer, kind, all.find(row => row.id === id)));
    };
    const visibility = toggle('Visible', layer.visible, visible => Doc.change(visible ? 'Show layer' : 'Hide layer', () => { layer.visible = visible; }));
    const currentParent = Doc.groupOf(layer);
    const location = [heading, visibility,
      h('button', { class: 'btn small mn-input', onclick: () => {
        Player.stop();
        Doc.go(Doc.fi, all.indexOf(layer));
        this.dialog?.close();
      } }, 'Select layer in scene')];
    if (layer.rig || Doc.riggedGroupOf(layer)) {
      location.push(h('p', { class: 'mn-note' }, 'Character hierarchy • ' + (currentParent?.name || 'Scene root')));
    } else {
      const dests = all.filter(group => Doc.isGroup(group) && !group.rig && !Doc.riggedGroupOf(group) &&
        (group === currentParent || !this.reaches(group, layer, 'peg')));
      const groups = [option(currentParent ? '@out' : '', currentParent ?
        'Move out to ' + (Doc.groupOf(currentParent)?.name || 'scene root') : 'Scene root'),
        ...dests.map(group => option(group.id, group.name))];
      location.push(choices('Parent group', groups, currentParent?.id || '', id => {
        if (id === '@out') Doc.setGroup(layer, null);
        else if (id && id !== currentParent?.id) Doc.setGroup(layer, all.find(group => group.id === id));
      }));
      location.push(h('button', { class: 'btn small mn-group-action', dataset: { mnFocus: 'create-group' },
        onclick: () => Doc.groupLayers([all.indexOf(layer)]) }, icon('folder'), 'Put in new group'));
    }
    if (this.canUsePegs(layer)) location.push(section('Peg connection',
      input('peg', 'Follow layer or group', 'No peg input'),
      h('p', { class: 'mn-note' }, 'This layer inherits the source’s keyed movement and keeps its own peg keys.')));
    if (!this.canUseEffects(layer)) return location;
    const fx = layer.fx || {};
    function editEffect(key, patch, label) {
      Doc.change(label, () => {
        layer.fx = { ...layer.fx, [key]: { ...MegaFx.FX[key].d, ...layer.fx?.[key], ...patch } };
      });
    }
    const below = this.below(layer);
    const mask = fx.mask || {};
    const mode = choices('Mask', [option('off', 'Off'), option('in', 'Keep inside'), option('out', 'Keep outside')],
      !mask.on ? 'off' : mask.invert ? 'out' : 'in', value => editEffect('mask', { on: value !== 'off', invert: value === 'out' }, 'Change matte'));
    const matte = this.accepts(layer, 'matte') ? [input('matte', 'Matte source', 'Layer directly below'), mode] : [mode];
    if (!layer.megaInputs?.matte) {
      const siblings = all.filter(row => row !== layer && row.parent === layer.parent).reverse();
      if (siblings.length) {
        const options = siblings.map(row => option(row.id, row.name));
        if (!below) options.unshift(h('option', { disabled: true, value: '' }, 'Choose a layer'));
        matte.push(choices('Layer directly below', options, below?.id || '', id => {
          const source = all.find(row => row.id === id);
          if (!source || source === below) return;
          const from = all.indexOf(layer), index = all.indexOf(source);
          Doc.moveLayer(from, index + (from > index ? 1 : 0));
        }), h('p', { class: 'mn-note' }, 'Choose a matte source to mask without changing the layer order.'));
      } else {
        matte.push(h('p', { class: 'mn-note' }, 'Choose another drawing as the matte or add a layer directly below.'));
      }
    }
    const effects = Object.keys(MegaFx.FX).filter(key => key !== 'mask').map(key =>
      toggle(MegaFx.FX[key].name, !!fx[key]?.on,
        on => editEffect(key, { on }, (on ? 'Enable ' : 'Disable ') + MegaFx.FX[key].name)));
    return [...location, section('Matte connection', ...matte), section('Layer effects', ...effects)];
  },
};
