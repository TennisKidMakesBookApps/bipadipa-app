'use strict';
/* The open project. A project is a grid: frames × layers. Each slot holds a Cell (the drawing on that
   layer in that frame). Cells are kept cropped to their content to save memory, and expanded to the
   full canvas size only while being edited. */

class Cell {
  constructor(canvas = null, x = 0, y = 0, id = uid()) {
    this.id = id;
    this.canvas = canvas;   // cropped drawing (or full-size while being edited); null = empty
    this.x = x; this.y = y; // where the cropped drawing sits on the full canvas
    this.full = false;
    this.version = 1;       // bumped on every change
    this.saved = 0;         // version that is stored on disk
  }
}

const Doc = {
  p: null, fi: 0, li: 0, active: null, dirty: false,
  rev: 1, layersRev: 1, clip: null,

  get frame() { return this.p.frames[this.fi]; },
  get layer() { return this.p.layers[this.li]; },

  newLayer(name) { return { id: uid(), name, visible: true, locked: false, opacity: 1, blend: 'source-over', alphaLock: false }; },

  /* ---------- layer groups ----------
     A group is a layer entry { kind: 'group', open } with no drawings of its own. The layers inside it (which can
     be groups too) have parent: <group id> and always sit right below it in p.layers (bottom first), so
     everything that walks the flat list keeps working. A group can be rigged (group.rig, kind 'bones'): every
     layer inside it, at any depth, is then a part of that character (bonerig.js). */
  newGroup(name) { return { ...this.newLayer(name), kind: 'group', open: true }; },
  isGroup(l) { return !!l && l.kind === 'group'; },
  groupOf(l) { return l && l.parent && this.p ? this.p.layers.find((g) => g.id === l.parent) || null : null; },
  /* The groups a layer is in: its own group first, then that group's group... */
  ancestors(l) {
    const out = [];
    for (let g = this.groupOf(l); g && out.length < 64 && !out.includes(g); g = this.groupOf(g)) out.push(g);
    return out;
  },
  isUnder(l, g) { return this.ancestors(l).includes(g); },
  childrenOf(g) { return this.p.layers.filter((l) => l.parent === g.id); },
  /* Every drawing layer inside a group, at any depth, bottom first. */
  partsOf(g) { return this.p.layers.filter((l) => l.kind !== 'group' && this.isUnder(l, g)); },
  depth(l) { return this.ancestors(l).length; },
  /* Hidden in the lists because a group it is in is closed. */
  isFolded(l) { return this.ancestors(l).some((g) => !g.open); },
  /* An open group (not a character) has no row of its own: its layers carry its name as a tag instead.
     Closed, it is one row showing everything inside it. */
  headless(l) { return !!l && l.kind === 'group' && !l.rig && !!l.open; },
  /* The open group whose name tag a layer shows (null if none). */
  tagOf(l) { const g = this.groupOf(l); return g && this.headless(g) ? g : null; },
  /* Open or close a group, keeping something you can see picked: opening picks its top layer,
     closing (while one of its layers is picked) picks the group. */
  toggleGroup(g, open = !g.open) {
    const p = this.p;
    if (open && !g.rig && this.layer === g) {
      const top = p.layers.slice().reverse().find((x) => x.kind !== 'group' && this.isUnder(x, g));
      if (top) this.go(this.fi, p.layers.indexOf(top));
    }
    if (!open && this.isUnder(this.layer, g)) this.go(this.fi, p.layers.indexOf(g));
    this.layerProp(g, 'open', open);
  },
  /* A closed group (not a rigged character) is ONE row on the timeline and works like one layer (Luke, 2026-12-08:
     "i can touch the entire thing"): its frame menu, Between, stretching and the lasso change all its layers together.
     Its layers stay separate; open the group to work on one of them. */
  plainGroup(l) { return !!l && l.kind === 'group' && !l.rig; },
  /* The layers a row stands for: the layer itself, or every drawing layer inside a group. */
  layersOf(l) { return this.plainGroup(l) ? this.partsOf(l) : [l]; },
  /* The closed group whose row shows this layer (the outermost closed one), or null (also for rigged characters). */
  closedRowOf(l) {
    let out = null;
    for (const g of [l, ...this.ancestors(l)]) if (g && g.kind === 'group' && !g.open) out = g;
    return out && !out.rig && !this.riggedGroupOf(out) ? out : null;
  },
  /* Frames a and b show the same drawings on this row (a drawing held / stretched over both). */
  sameOn(a, b, l) { return this.layersOf(l).every((x) => a.cells[x.id] === b.cells[x.id]); },
  /* Anything drawn on this row on frame i. */
  inkOn(i, l) { const f = this.p.frames[i]; return !!f && this.layersOf(l).some((x) => this.hasInk(f.cells[x.id])); },
  /* The rigged group (character) a layer is a part of, or null. */
  riggedGroupOf(l) { return this.ancestors(l).find((g) => g.rig) || null; },
  /* The drawing shown for a layer on a frame. A part of a rigged character keeps its drawing on later frames
     until a new version is drawn, so it uses the nearest earlier drawing. */
  /* A rigged character's part drawn for just this frame (a swap: a smear, an impact pose): the frames after it show
     the part's usual drawing again instead of keeping this one. */
  isOnce(frame, l) { return !!(frame.once && frame.once[l.id]); },
  setOnce(i, l, on) {
    this.change(on ? 'Just this frame' : 'Keep this drawing', () => {
      const f = this.p.frames[i];
      f.once = { ...(f.once || {}) };
      if (on) f.once[l.id] = true; else delete f.once[l.id];
      f.v++;
    });
  },
  /* A layer's frame box that was deleted (Luke, 2026-12-17): its place in the row stays blank, everything else stays where
     it is. Drawing there brings the box back (frame.gone = { layerId: true }, only counts while there is no drawing). */
  isGone(i, l) { const f = this.p.frames[i], ls = this.layersOf(l); return !!(f && f.gone && ls.length && ls.every((x) => f.gone[x.id] && !f.cells[x.id])); },
  shownCell(frame, l) {
    const c = frame.cells[l.id];
    if (c && c.canvas) return c;
    return this.riggedGroupOf(l) ? BoneRig.heldCell(l, frame) : c;
  },
  /* Keep each group's layers together, right below the group, in the order they already had. */
  normalizeLayers() {
    const p = this.p;
    if (!p) return;
    const byId = new Map(p.layers.map((l) => [l.id, l]));
    for (const l of p.layers) {
      if (l.parent && (!byId.has(l.parent) || byId.get(l.parent).kind !== 'group')) delete l.parent;
    }
    for (const l of p.layers) { // a group can't end up inside itself
      const seen = new Set([l]);
      for (let g = l.parent && byId.get(l.parent); g; g = g.parent && byId.get(g.parent)) { if (seen.has(g)) { delete l.parent; break; } seen.add(g); }
    }
    const out = [], emit = (l) => {
      if (l.kind === 'group') for (const c of p.layers) if (c.parent === l.id) emit(c);
      out.push(l);
    };
    for (const l of p.layers) if (!l.parent) emit(l);
    const cur = p.layers[this.li];
    p.layers = out;
    this.li = Math.max(0, out.indexOf(cur));
    this.renumber();
  },
  /* Layers with a plain number name are numbered by where they sit, top to bottom (the top one is 1), the moment anything moves:
     "Layer 1, 2, 3..." on their own, "Sub layer 1, 2, 3..." inside a group. Names you typed yourself stay. */
  renumber(p = this.p) {
    const count = new Map();
    for (const l of p.layers.slice().reverse()) { // p.layers is bottom first
      if (l.rig || !this.isDefaultName(l.name)) continue;
      const key = l.parent || '', n = (count.get(key) || 0) + 1;
      count.set(key, n);
      l.name = (l.parent ? 'Sub layer ' : 'Layer ') + n;
    }
  },
  /* A drawing shared by several frames (stretched) must cover frames that sit next to each other. When something
     leaves gaps (clearing, deleting or moving a frame in the middle, giving one frame its own copy), each separate
     stretch gets its own copy; otherwise changing one would secretly change the others. Returns how many split. */
  splitSharedRuns(p = this.p) {
    if (!p) return 0;
    let n = 0;
    for (const l of p.layers) {
      const seen = new Map(); // cell -> index of the last frame it was on
      for (let i = 0; i < p.frames.length; i++) {
        const c = p.frames[i].cells[l.id];
        if (!c) continue;
        const last = seen.get(c);
        if (last !== undefined && last !== i - 1) {
          // a gap: this stretch (from here while the same cell continues) gets its own copy
          const copy = this.cloneCell(c) || new Cell();
          for (let j = i; j < p.frames.length && p.frames[j].cells[l.id] === c; j++) { p.frames[j].cells[l.id] = copy; p.frames[j].v++; }
          seen.set(copy, i);
          n++;
          continue;
        }
        seen.set(c, i);
      }
    }
    return n;
  },
  /* Something is on a frame: a drawing on any layer, or a character (a character shows on every frame). */
  hasContent(f) {
    for (const k in f.cells) { const c = f.cells[k]; if (c && c.canvas && (!c.full || trimBounds(c.canvas))) return true; }
    for (const l of this.p.layers) if (l.rig && l.visible && (l.kind === 'group' ? this.partsOf(l).length : l.rig.parts.length)) return true;
    return false;
  },
  /* Empty frames at the very end (after the last frame with something on it) are removed by themselves. Empty
     frames in the middle stay, and so does the frame you are on (a new frame waiting to be drawn on). */
  trimEmptyEnd() {
    const p = this.p;
    if (!p || p.frames.length < 2 || (typeof Player !== 'undefined' && Player.playing) || Tools.strokeActive) return 0;
    let last = p.frames.length - 1;
    while (last > 0 && !this.hasContent(p.frames[last])) {
      if (Mega.hasTiming(p.frames[last].id)) break;
      last--;
    }
    const keep = Math.max(last, this.fi), n = p.frames.length - 1 - keep;
    if (n <= 0) return 0;
    p.frames.length = keep + 1;
    this.structChanged();
    this.markDirty();
    UI.toast(`Removed ${n} empty frame${n > 1 ? 's' : ''} at the end`, 2200);
    return n;
  },
  /* Names: top-level layers are "Layer N"; layers inside a group are "Sub layer N" (counted within that group). */
  nextLayerName(parentId) {
    const p = this.p, inside = !!parentId, base = inside ? 'Sub layer ' : 'Layer ';
    const taken = new Set(p.layers.filter((l) => (l.parent || null) === (parentId || null)).map((l) => l.name));
    if (!inside) for (const l of p.layers) taken.add(l.name);
    let n = 1;
    while (taken.has(base + n)) n++;
    return base + n;
  },
  /* Groups made before the naming rule ("Group 1" holding "Layer 2"): the group takes its top layer's name and
     the layers inside with plain names become Sub layer 1, 2... Returns how many groups were renamed. */
  renameOldGroups(p = this.p) {
    let n = 0;
    for (const g of p.layers) {
      if (g.kind !== 'group' || g.rig || !/^Group \d+$/.test(g.name)) continue;
      const kids = p.layers.filter((l) => l.parent === g.id && l.kind !== 'group' && /^Layer \d+$/.test(l.name));
      if (!kids.length) continue;
      g.name = kids[kids.length - 1].name;
      kids.forEach((l, i) => { l.name = 'Sub layer ' + (i + 1); });
      n++;
    }
    return n;
  },
  isDefaultName(name) { return /^(Sub )?[Ll]ayer \d+$/.test(name); },
  /* Put layers (indices) into a new group, which sits where the top one was (in the same group as it). */
  groupLayers(indices, name = null) {
    this.change('Make group', () => {
      const p = this.p, ls = indices.map((i) => p.layers[i]).filter(Boolean);
      if (!ls.length) return;
      const topIdx = Math.max(...ls.map((l) => p.layers.indexOf(l))), top = p.layers[topIdx];
      const one = ls.length === 1 && ls[0].kind !== 'group';
      const g = this.newGroup(name || (one ? ls[0].name : this.nextLayerName(top.parent)));
      if (top.parent) g.parent = top.parent;
      for (const l of ls) l.parent = g.id;
      if (one && !name && this.isDefaultName(ls[0].name)) ls[0].name = 'Sub layer 1';
      p.layers.splice(topIdx + 1, 0, g);
      this.li = topIdx; // the top layer inside stays picked (the open group has no row of its own)
    });
  },
  ungroup(g) {
    this.change(g.rig ? 'Ungroup (remove the rig)' : 'Ungroup', () => {
      for (const l of this.childrenOf(g)) { if (g.parent) l.parent = g.parent; else delete l.parent; }
      this.p.layers.splice(this.p.layers.indexOf(g), 1);
    });
  },
  /* A character back to plain layers (Luke, 2026-12-21: "disassemble"): its layers leave the character's group, the group
     with its bones and poses is deleted, and the layers forget which bones moved them. They show their drawings as drawn. */
  disassemble(g) {
    const parts = this.partsOf(g), first = this.childrenOf(g)[0];
    this.change('Disassemble character', () => {
      for (const l of parts) { l.bindTo = ''; l.role = ''; l.attach = ''; }
      for (const l of this.childrenOf(g)) { if (g.parent) l.parent = g.parent; else delete l.parent; }
      this.p.layers.splice(this.p.layers.indexOf(g), 1);
      if (first) this.li = this.p.layers.indexOf(first);
    });
    if (typeof Rig !== 'undefined') Rig.sel = null;
    UI.toast('"' + g.name + '" is separate layers again. Undo puts the character back.', 3200);
  },
  /* Move a layer (or a group, with all inside it) into group g, on top; or out of its group (g = null). */
  setGroup(l, g) {
    if (g && (g === l || this.isUnder(g, l))) { UI.toast('A group can’t go inside itself'); return; }
    this.change(g ? 'Move into group' : 'Take out of group', () => {
      const p = this.p, was = this.groupOf(l);
      if (g) {
        l.parent = g.id;
        p.layers.splice(p.layers.indexOf(l), 1);
        p.layers.splice(p.layers.indexOf(g), 0, l);
      } else if (was) {
        if (was.parent) l.parent = was.parent; else delete l.parent;
        p.layers.splice(p.layers.indexOf(l), 1);
        p.layers.splice(p.layers.indexOf(was) + 1, 0, l);
      }
      this.li = p.layers.indexOf(l);
    });
  },
  newFrame() { return { id: uid(), hold: 1, cells: {}, v: 1 }; },
  defaultSettings() {
    return {
      onion: { on: true, before: 1, after: 0, opacity: 0.35, tint: true, above: false, layerOnly: false },
      grid: { on: false, size: 64, thirds: false, center: false, safe: true },
      // Export choices for this animation. null = what its mode suggests.
      export: { format: null, scale: null, target: 'project', fit: 'blur' },
    };
  },

  create({ name, width, height, fps, bg, transparent, mode = null }) {
    return {
      id: uid(), name, width, height, fps, mode: Modes.get(mode) ? mode : null, created: Date.now(), modified: Date.now(),
      bg: { color: bg || '#ffffff', transparent: !!transparent, fit: 'contain', image: null, blob: null },
      layers: [this.newLayer('Layer 1')], frames: [this.newFrame()],
      audio: { tracks: [], assets: {} }, settings: this.defaultSettings(),
    };
  },

  open(p, fi = 0, li = 0) {
    this.p = p;
    this.fi = clamp(fi, 0, p.frames.length - 1);
    this.li = clamp(li, 0, p.layers.length - 1);
    this.active = null; this.dirty = false; this.rev++; this.layersRev++;
    History.clear();
    Bus.emit('project');
  },
  close() { this.p = null; this.active = null; History.clear(); },

  /* The project as stored (frames: [{id, hold, cells: {layerId: cellId}}]). p: the open one, or another (a character). */
  serialize(frames, p = this.p, fi = this.fi, li = this.li) {
    return {
      id: p.id, name: p.name, width: p.width, height: p.height, fps: p.fps, mode: p.mode || null, created: p.created, modified: p.modified,
      fi, li, version: 1, character: !!p.character,
      bg: { color: p.bg.color, transparent: p.bg.transparent, fit: p.bg.fit, blob: p.bg.blob || null },
      layers: p.layers.map((l) => (l.rig ? { ...l, rig: Rig.toData(l.rig) } : { ...l })),
      frames, audio: { tracks: p.audio.tracks }, settings: p.settings,
      ...MegaVector.serialized(p),
      ref: p.ref ? { blob: p.ref.blob, mode: p.ref.mode, opacity: p.ref.opacity, above: !!p.ref.above, x: p.ref.x, y: p.ref.y, s: p.ref.s, hidden: !!p.ref.hidden } : null,
    };
  },

  /* ---------- navigation ---------- */
  go(fi, li = this.li) {
    const p = this.p;
    fi = clamp(fi, 0, p.frames.length - 1);
    li = clamp(li, 0, p.layers.length - 1);
    if (fi === this.fi && li === this.li) return;
    if (Selection.floating) Selection.commit();
    Tools.cancelActive();
    const fc = fi !== this.fi, lc = li !== this.li;
    this.fi = fi; this.li = li;
    if (fc) this.trimEmptyEnd();
    if (fc) Bus.emit('frame');
    if (lc) Bus.emit('layer');
    Stage.dirty();
  },

  /* ---------- pixels ---------- */
  expand(cell) {
    if (cell.full) return cell.canvas;
    const c = createCanvas(this.p.width, this.p.height);
    if (cell.canvas) c.getContext('2d').drawImage(cell.canvas, cell.x, cell.y);
    cell.canvas = c; cell.x = 0; cell.y = 0; cell.full = true;
    return c;
  },
  compact(cell) {
    if (!cell || !cell.full) return;
    const b = trimBounds(cell.canvas);
    if (!b) cell.canvas = null;
    else if (b.w !== cell.canvas.width || b.h !== cell.canvas.height) {
      cell.canvas = cropCanvas(cell.canvas, b.x, b.y, b.w, b.h);
      cell.x = b.x; cell.y = b.y;
    }
    cell.full = false;
  },
  activate(cell) {
    if (this.active && this.active !== cell) this.compact(this.active);
    this.active = cell;
    this.expand(cell);
    return cell;
  },
  /* The full-size, editable cell for a frame + layer (created if missing). */
  editCell(frame = this.frame, layer = this.layer) {
    let c = frame.cells[layer.id];
    if ((!c || !c.canvas) && this.riggedGroupOf(layer)) { const held = BoneRig.heldCell(layer, frame); if (held) { c = this.cloneCell(held); frame.cells[layer.id] = c; } }
    if (!c) { c = new Cell(); frame.cells[layer.id] = c; }
    return this.activate(c);
  },
  cellFromCanvas(c) {
    const b = trimBounds(c);
    if (!b) return new Cell();
    return new Cell(b.w === c.width && b.h === c.height ? c : cropCanvas(c, b.x, b.y, b.w, b.h), b.x, b.y);
  },
  cloneCell(cell) {
    if (!cell || !cell.canvas) return null;
    if (cell.full) {
      const b = trimBounds(cell.canvas);
      return b ? MegaVector.copy(cell, new Cell(cropCanvas(cell.canvas, b.x, b.y, b.w, b.h), b.x, b.y)) : null;
    }
    return MegaVector.copy(cell, new Cell(copyCanvas(cell.canvas), cell.x, cell.y));
  },
  cloneFrame(f) {
    const n = this.newFrame();
    n.hold = f.hold;
    if (f.once) n.once = { ...f.once };
    if (f.gone) n.gone = { ...f.gone };
    for (const k in f.cells) { const c = this.cloneCell(f.cells[k]); if (c) n.cells[k] = c; }
    return n;
  },
  touch(cell, frame) {
    cell.version++;
    if (frame) frame.v++;
    // A stretched drawing is one Cell shared by neighbouring frames; they all changed.
    for (const f of this.p.frames) if (f !== frame) for (const k in f.cells) if (f.cells[k] === cell) { f.v++; break; }
    this.rev++;
    this.markDirty();
    Bus.emit('content', frame);
    Stage.dirty();
  },
  markDirty() {
    if (!this.p) return;
    this.dirty = true;
    this.p.modified = Date.now();
    Saver.schedule();
  },

  /* ---------- timing (a frame can be held for several "units"; fps units per second) ---------- */
  starts() {
    const fr = this.p.frames, s = new Array(fr.length + 1);
    let u = 0;
    for (let i = 0; i < fr.length; i++) { s[i] = u; u += fr[i].hold; }
    s[fr.length] = u;
    return s;
  },
  totalUnits() { let u = 0; for (const f of this.p.frames) u += f.hold; return u; },
  duration() { return this.totalUnits() / this.p.fps; },
  timeOf(i) { return this.starts()[i] / this.p.fps; },
  frameAtUnit(u, starts = this.starts()) {
    let lo = 0, hi = this.p.frames.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= u) lo = m; else hi = m - 1; }
    return lo;
  },

  /* ---------- structure changes, all undoable through snapshots ---------- */
  snap() {
    const p = this.p;
    return {
      size: [p.width, p.height], mode: p.mode || null,
      layers: p.layers.slice(), props: p.layers.map((l) => ({ ...l, rig: l.rig ? Rig.clone(l.rig) : undefined })),
      frames: p.frames.map((f) => [f, { ...f.cells }, f.hold, { ...(f.once || {}) }, { ...(f.gone || {}) }]),
      audio: JSON.stringify(p.audio.tracks), fi: this.fi, li: this.li,
      mega: p.settings.mega || null, // Mega Studio: camera, palette, controllers (replaced, never changed in place)
    };
  },
  restore(s) {
    const p = this.p;
    const resized = s.size[0] !== p.width || s.size[1] !== p.height;
    p.width = s.size[0]; p.height = s.size[1]; p.mode = s.mode;
    p.layers = s.layers.slice();
    s.layers.forEach((l, i) => {
      for (const k of Object.keys(l)) if (!(k in s.props[i])) delete l[k];
      Object.assign(l, s.props[i], { rig: s.props[i].rig ? Rig.clone(s.props[i].rig) : undefined });
    });    p.frames = s.frames.map(([f, cells, hold, once, gone]) => { f.cells = { ...cells }; f.hold = hold; f.once = { ...once }; f.gone = { ...gone }; f.v++; return f; });
    p.audio.tracks = JSON.parse(s.audio);
    if (s.mega) p.settings.mega = s.mega; else delete p.settings.mega;
    this.fi = clamp(s.fi, 0, p.frames.length - 1);
    this.li = clamp(s.li, 0, p.layers.length - 1);
    if (resized) Stage.setupDoc();
    this.structChanged();
  },
  change(label, fn) {
    if (Selection.floating) Selection.commit();
    Tools.cancelActive();
    const before = this.snap();
    const r = fn();
    this.normalizeLayers();
    this.splitSharedRuns();
    this.pushChange(label, before);
    return r;
  },
  pushChange(label, before) {
    const after = this.snap();
    History.push({ label, undo: () => this.restore(before), redo: () => this.restore(after) });
    this.structChanged();
  },
  structChanged() {
    this.rev++; this.layersRev++;
    const cur = this.p.frames[this.fi] && this.p.layers[this.li] ? this.p.frames[this.fi].cells[this.p.layers[this.li].id] : null;
    if (this.active && this.active !== cur) { this.compact(this.active); this.active = null; }
    this.markDirty();
    Bus.emit('structure');
    Stage.dirty();
  },

  /* frames */
  addFrame(at = this.fi + 1) {
    this.change('New frame', () => { this.p.frames.splice(at, 0, this.newFrame()); this.fi = at; });
  },
  duplicateFrame(i = this.fi) {
    this.change('Duplicate frame', () => { this.p.frames.splice(i + 1, 0, this.cloneFrame(this.p.frames[i])); this.fi = i + 1; });
  },
  deleteFrames(list) {
    const set = new Set(list);
    if (!set.size) return;
    this.change(set.size > 1 ? 'Delete frames' : 'Delete frame', () => {
      const p = this.p;
      p.frames = p.frames.filter((f, i) => !set.has(i));
      if (!p.frames.length) p.frames.push(this.newFrame());
      this.fi = clamp(Math.min(...set) - 1, 0, p.frames.length - 1);
    });
  },
  /* Move the frames at `list` so they land before original index `to`. */
  moveFrames(list, to) {
    const p = this.p, set = new Set(list);
    const moving = p.frames.filter((f, i) => set.has(i));
    const rest = p.frames.filter((f, i) => !set.has(i));
    const at = clamp(to - list.filter((i) => i < to).length, 0, rest.length);
    const next = rest.slice();
    next.splice(at, 0, ...moving);
    if (next.every((f, i) => f === p.frames[i])) return;
    this.change('Move frames', () => { p.frames = next; this.fi = at; });
  },
  reverseFrames(list) {
    const p = this.p, idx = list.slice().sort((a, b) => a - b);
    if (idx.length < 2) return;
    this.change('Reverse frames', () => {
      const fr = idx.map((i) => p.frames[i]).reverse();
      idx.forEach((i, k) => (p.frames[i] = fr[k]));
    });
  },
  setHold(list, hold) {
    this.change('Frame length', () => { for (const i of list) this.p.frames[i].hold = clamp(hold | 0, 1, 99); });
  },
  /* Frames around fi where this layer shows the very same drawing (a stretched drawing). */
  runOf(fi, layer = this.layer) {
    const fr = this.p.frames, f = fr[fi], ls = this.layersOf(layer);
    const c = f ? (ls.length === 1 && ls[0] === layer ? f.cells[layer.id] : ls.map((l) => f.cells[l.id]).find(Boolean)) : null;
    let start = fi, end = fi;
    if (c) {
      while (start > 0 && this.sameOn(fr[start - 1], f, layer)) start--;
      while (end < fr.length - 1 && this.sameOn(fr[end + 1], f, layer)) end++;
    }
    return { start, end, cell: c || null };
  },
  /* Stretch the drawing at frame fi on a layer so it shows until frame `last` (adds frames if needed).
     Frames it covers show that one drawing; shortening it leaves the uncovered frames empty on this layer. */
  stretchCell(fi, layer, last) {
    const p = this.p, run = this.runOf(fi, layer);
    last = clamp(Math.round(last), run.start, run.start + 2000);
    if (last === run.end) return;
    const group = this.plainGroup(layer), ls = this.layersOf(layer);
    this.change('Stretch drawing', () => {
      while (p.frames.length <= last) p.frames.push(this.newFrame());
      for (const l of ls) {
        // a group: each of its layers keeps showing its own drawing (an empty one stays empty)
        let cell = p.frames[run.start].cells[l.id];
        if (!cell && !group) { cell = new Cell(); p.frames[run.start].cells[l.id] = cell; }
        for (let j = run.start; j <= Math.max(last, run.end); j++) {
          const f = p.frames[j];
          if (j <= last) { if (cell) f.cells[l.id] = cell; else delete f.cells[l.id]; }
          else if (cell && f.cells[l.id] === cell) delete f.cells[l.id];
          f.v++;
        }
      }
      this.fi = clamp(this.fi, 0, p.frames.length - 1);
    });
  },
  /* Give this frame its own copy of a stretched drawing, so editing it changes only this frame. */
  detachCell(fi, layer = this.layer) {
    const run = this.runOf(fi, layer);
    if (run.start === run.end) return;
    this.change('Separate drawing', () => {
      const f = this.p.frames[fi];
      for (const l of this.layersOf(layer)) {
        const c = this.cloneCell(f.cells[l.id]);
        if (c) f.cells[l.id] = c; else delete f.cells[l.id];
      }
      f.v++;
    });
  },
  clearFrame(i = this.fi, layerOnly = false) {
    const f = this.p.frames[i];
    this.change('Clear', () => {
      if (layerOnly) delete f.cells[this.layer.id];
      else f.cells = {};
      f.v++;
    });
  },
  /* ---------- copy and paste (2026-12-07, Luke's request) ----------
     One clipboard, `Doc.clip`: whole frames (the Copy button at the top, the frame menu, the frame viewer), or one
     layer's drawing (double-tap a frame → Copy): { kind: 'frames', frames: [{ hold, cells: { layerId: Cell }, keys }] }
     or { kind: 'drawing', layerId, cell }, or what was lassoed: { kind: 'selection', sel } (Selection.copy). Key poses of rigged characters come along with whole frames. */
  /* Anything drawn on this cell? Remembered until it changes: looking means reading every pixel back, far too slow on
     an iPad to do for each frame that plays. */
  hasInk(cell) {
    if (!cell || !cell.canvas) return false;
    if (cell.full) return !!trimBounds(cell.canvas); // being drawn on
    const k = cell.inkSeen;
    if (k && k.canvas === cell.canvas && k.version === cell.version) return k.on;
    const on = !!trimBounds(cell.canvas);
    cell.inkSeen = { canvas: cell.canvas, version: cell.version, on };
    return on;
  },
  frameEmpty(i) { const f = this.p.frames[i]; return !this.p.layers.some((l) => l.kind !== 'group' && this.hasInk(f.cells[l.id])); },
  copyFrames(list) {
    const p = this.p;
    this.clip = { kind: 'frames', frames: list.slice().sort((a, b) => a - b).map((i) => {
      const f = p.frames[i], cells = {}, keys = {};
      for (const l of p.layers) {
        const c = this.cloneCell(f.cells[l.id]);
        if (c) cells[l.id] = c;
        if (l.rig && l.rig.keys && l.rig.keys[f.id]) keys[l.id] = JSON.parse(JSON.stringify(l.rig.keys[f.id]));
      }
      return { hold: f.hold, cells, keys };
    }) };
    Bus.emit('clipboard');
    UI.toast(list.length > 1 ? list.length + ' frames copied' : 'Copied frame ' + (list[0] + 1) + ' (all its layers)');
  },
  copyDrawing(i, layer) {
    if (this.plainGroup(layer)) { // a closed group: all its layers' drawings ({ kind: 'group', groupId, cells })
      const f = this.p.frames[i], cells = {};
      for (const l of this.partsOf(layer)) { const c = this.cloneCell(f.cells[l.id]); if (c) cells[l.id] = c; }
      if (!this.inkOn(i, layer)) { UI.toast('Nothing is drawn there to copy'); return; }
      this.clip = { kind: 'group', groupId: layer.id, cells };
      Bus.emit('clipboard');
      UI.toast(`Copied ${layer.name} on frame ${i + 1} (all its layers)`);
      return;
    }
    const c = this.cloneCell(this.p.frames[i].cells[layer.id]);
    if (!c || !trimBounds(c.canvas)) { UI.toast('Nothing is drawn there to copy'); return; }
    this.clip = { kind: 'drawing', layerId: layer.id, cell: c };
    Bus.emit('clipboard');
    UI.toast(`Copied ${layer.name} on frame ${i + 1}`);
  },
  /* Fill frame f from a copied frame (layers that are gone are skipped). Inside change(). */
  putFrame(f, c) {
    for (const l of this.p.layers) {
      if (c.cells[l.id]) f.cells[l.id] = this.cloneCell(c.cells[l.id]);
      if (c.keys && c.keys[l.id] && l.rig) l.rig.keys[f.id] = JSON.parse(JSON.stringify(c.keys[l.id]));
    }
    f.v++;
  },
  /* The layer a copied drawing goes on: the layer you are on, or the one it came from. */
  pasteLayer() {
    const cur = this.layer, clip = this.clip;
    if (cur && cur.kind !== 'group' && !cur.rig) return cur;
    return this.p.layers.find((l) => l.id === clip.layerId && l.kind !== 'group') || null;
  },
  /* A copied group's drawings onto frame f (its layers that are gone are skipped). Inside change(). */
  putGroup(f, g, clip) {
    for (const l of this.partsOf(g)) { const c = this.cloneCell(clip.cells[l.id]); if (c) f.cells[l.id] = c; else delete f.cells[l.id]; }
    f.v++;
  },
  clipGroup() { return this.p.layers.find((l) => l.id === this.clip.groupId && this.plainGroup(l)) || null; },
  /* Paste as new frames at `at`. */
  pasteFrames(at = this.fi + 1) {
    const clip = this.clip;
    if (!clip) return;
    if (clip.kind === 'selection') { this.addFrame(at); Selection.paste(clip.sel); Selection.commit(); return; }
    if (clip.kind === 'group') {
      const g = this.clipGroup();
      if (!g) { UI.toast('The group that was copied is gone'); return; }
      this.change('Paste', () => { const f = this.newFrame(); this.putGroup(f, g, clip); this.p.frames.splice(at, 0, f); this.fi = at; this.li = this.p.layers.indexOf(g); });
      return;
    }
    const l = clip.kind === 'drawing' ? this.pasteLayer() : null;
    if (clip.kind === 'drawing' && !l) { UI.toast('Pick a drawing layer to paste on'); return; }
    this.change('Paste', () => {
      const p = this.p, list = clip.kind === 'drawing' ? [null] : clip.frames;
      const frames = list.map((c) => {
        const f = this.newFrame();
        if (c) { f.hold = c.hold; this.putFrame(f, c); } else f.cells[l.id] = this.cloneCell(clip.cell);
        return f;
      });
      p.frames.splice(at, 0, ...frames);
      this.fi = at;
      if (l) this.li = p.layers.indexOf(l);
    });
  },
  /* Put a copied drawing on layer l of frame f, on top of what is drawn there (nothing is lost). Inside change().
     A character's part shows one drawing at a time, so there it takes the old one's place. */
  layOn(f, l, cell) {
    const c = this.cloneCell(cell), under = c && this.hasInk(f.cells[l.id]) && !this.riggedGroupOf(l) ? this.cloneCell(f.cells[l.id]) : null;
    if (!c) return;
    if (!under) { f.cells[l.id] = c; return; }
    const r = rectUnion({ x: under.x, y: under.y, w: under.canvas.width, h: under.canvas.height }, { x: c.x, y: c.y, w: c.canvas.width, h: c.canvas.height });
    const cv = createCanvas(r.w, r.h), x = cv.getContext('2d');
    x.drawImage(under.canvas, under.x - r.x, under.y - r.y);
    x.drawImage(c.canvas, c.x - r.x, c.y - r.y);
    f.cells[l.id] = new Cell(cv, r.x, r.y);
  },
  /* The very same drawing is there already (pasting it again would only thicken its soft edges). */
  sameCell(a, b) {
    a = this.cloneCell(a); b = this.cloneCell(b);
    if (!a || !b || a.x !== b.x || a.y !== b.y || a.canvas.width !== b.canvas.width || a.canvas.height !== b.canvas.height) return false;
    const px = (c) => c.canvas.getContext('2d').getImageData(0, 0, c.canvas.width, c.canvas.height);
    return sameImageData(px(a), px(b));
  },
  /* The two Paste buttons (Luke, 2026-12-17): Paste = onto the frame you are on; Paste next = onto the frame after it
     (made if there is none). Always on top of what is drawn there, never a surprise new frame. Several copied frames
     still go in as new frames. What was lassoed comes in as a selection you can move (Selection.paste). */
  paste(next = false) {
    const clip = this.clip, p = this.p;
    if (!clip) { UI.toast('Copy something first'); return; }
    if (Selection.floating) Selection.commit();
    if (clip.kind === 'selection') {
      if (!Tools.canDraw()) return;
      if (next) { if (this.fi + 1 < p.frames.length) this.go(this.fi + 1); else this.addFrame(this.fi + 1); }
      Selection.paste(clip.sel);
      return;
    }
    if (clip.kind === 'frames' && clip.frames.length > 1) { this.pasteFrames(this.fi + 1); return; }
    const at = this.fi + (next ? 1 : 0), to = p.frames[at];
    let put = [], pick = null, keys = null; // [layer, copied drawing]
    if (clip.kind === 'group') {
      pick = this.clipGroup();
      if (!pick) { UI.toast('The group that was copied is gone'); return; }
      put = this.partsOf(pick).map((l) => [l, clip.cells[l.id]]);
    } else if (clip.kind === 'drawing') {
      pick = this.pasteLayer();
      if (!pick) { UI.toast('Pick a drawing layer to paste on'); return; }
      put = [[pick, clip.cell]];
    } else {
      put = p.layers.map((l) => [l, clip.frames[0].cells[l.id]]);
      keys = clip.frames[0].keys;
    }
    put = put.filter(([l, c]) => c && !(to && this.sameCell(to.cells[l.id], c)));
    const posed = keys && p.layers.filter((l) => keys[l.id] && l.rig && JSON.stringify(to && l.rig.keys[to.id]) !== JSON.stringify(keys[l.id]));
    if (!put.length && !(posed && posed.length)) {
      if (next && to) this.go(at);
      UI.toast(next ? 'The next frame has that already' : 'That is on this frame already. Pick another frame first.');
      return;
    }
    this.change('Paste', () => {
      let f = to;
      if (!f) { f = this.newFrame(); if (clip.kind === 'frames') f.hold = clip.frames[0].hold; p.frames.push(f); }
      for (const [l, c] of put) this.layOn(f, l, c);
      for (const l of posed || []) l.rig.keys[f.id] = JSON.parse(JSON.stringify(keys[l.id]));
      f.v++;
      this.fi = at;
      if (pick) this.li = p.layers.indexOf(pick);
    });
  },
  /* Double-tap a frame → Copy forwards / Copy back: this layer's drawing onto the next / previous frame (made if
     there is none), and you go there. */
  copyDrawingTo(i, layer, dir) {
    const from = this.p.frames[i];
    if (!this.inkOn(i, layer)) { UI.toast('Nothing is drawn there to copy'); return; }
    this.change(dir > 0 ? 'Copy forwards' : 'Copy back', () => {
      const p = this.p;
      let j = i + dir;
      if (j < 0) { p.frames.unshift(this.newFrame()); j = 0; } else if (j >= p.frames.length) p.frames.push(this.newFrame());
      const f = p.frames[j];
      for (const l of this.layersOf(layer)) { const c = this.cloneCell(from.cells[l.id]); if (c) f.cells[l.id] = c; else delete f.cells[l.id]; }
      f.v++;
      this.fi = j; this.li = p.layers.indexOf(layer);
    });
  },
  /* Double-tap a frame → Delete, or hold it → Delete layer: just this layer's drawing on this frame. box: its box in the
     row goes too, also when nothing was drawn there. */
  deleteDrawing(i, layer, box = false) {
    const f = this.p.frames[i], ls = this.layersOf(layer);
    if (box ? this.isGone(i, layer) : !ls.some((l) => f.cells[l.id])) return;
    this.change('Delete drawing', () => {
      for (const l of ls) delete f.cells[l.id];
      if (box) f.gone = { ...(f.gone || {}), ...Object.fromEntries(ls.map((l) => [l.id, true])) };
      f.v++;
    });
  },

  /* layers */
  /* outside: true = a plain layer just above the group the current layer is in (not inside it). */
  addLayer(outside = false) {
    const cur0 = this.p.layers[this.li], g0 = outside && cur0 && (cur0.kind === 'group' ? cur0 : this.groupOf(cur0));
    if (g0) {
      this.change('New layer', () => {
        const p = this.p, l = this.newLayer(this.nextLayerName(g0.parent));
        if (g0.parent) l.parent = g0.parent;
        p.layers.splice(p.layers.indexOf(g0) + 1, 0, l);
        this.li = p.layers.indexOf(l);
      });
      return;
    }
    this.change('New layer', () => {
      const p = this.p;
      const cur = p.layers[this.li], parent = cur && cur.kind === 'group' ? cur.id : cur && cur.parent;
      const l = this.newLayer(this.nextLayerName(parent));
      if (cur && cur.kind === 'group') { l.parent = cur.id; p.layers.splice(this.li, 0, l); }
      // right under the current layer (Luke: the layer you're on must not get pushed down the list); the new one is picked
      else { if (cur && cur.parent) l.parent = cur.parent; p.layers.splice(this.li, 0, l); }
    });
  },
  deleteLayer(i = this.li) {
    const p = this.p;
    const target = p.layers[i], gone = target.kind === 'group' ? [...p.layers.filter((l) => this.isUnder(l, target)), target] : [target];
    if (!p.layers.some((l) => l.kind !== 'group' && !gone.includes(l))) { UI.toast('An animation needs at least one layer to draw on'); return; }
    this.change(target.kind === 'group' ? 'Delete group' : 'Delete layer', () => {
      p.layers = p.layers.filter((l) => !gone.includes(l));
      for (const l of gone) for (const f of p.frames) delete f.cells[l.id];
      this.li = clamp(i - gone.length, 0, p.layers.length - 1);
    });
  },
  duplicateLayer(i = this.li) {
    this.change('Duplicate layer', () => {
      const p = this.p, src = p.layers[i];
      const copy = (from, extra) => {
        const l = { ...from, id: uid(), ...extra };
        for (const f of p.frames) { const c = this.cloneCell(f.cells[from.id]); if (c) f.cells[l.id] = c; }
        return l;
      };
      const l = copy(src, { name: src.name + ' copy' });
      if (src.rig) l.rig = { ...Rig.clone(src.rig), id: uid(), name: src.rig.name + ' copy' };
      // a group is copied with everything inside it (groups inside it too)
      const inside = src.kind === 'group' ? p.layers.filter((x) => this.isUnder(x, src)) : [], ids = new Map([[src.id, l.id]]);
      const kids = inside.map((x) => { const c = copy(x, {}); ids.set(x.id, c.id); if (x.rig) c.rig = { ...Rig.clone(x.rig), id: uid() }; return c; });
      kids.forEach((c, k) => { c.parent = ids.get(inside[k].parent); });
      p.layers.splice(i + 1, 0, ...kids, l);
      this.li = i + 1 + kids.length;
    });
  },
  mergeDown(i = this.li) {
    const p = this.p;
    if (i <= 0) { UI.toast('There is no layer below to merge into'); return; }
    if (p.layers[i].rig || p.layers[i - 1].rig) { UI.toast('Character layers can’t be merged. They stay posable on their own layer.'); return; }
    if (p.layers[i].kind === 'group' || p.layers[i - 1].kind === 'group' || p.layers[i].parent !== p.layers[i - 1].parent) { UI.toast('Only two layers next to each other in the same group can be merged'); return; }
    this.change('Merge layers', () => {
      const up = p.layers[i], lo = p.layers[i - 1];
      for (const f of p.frames) {
        const a = f.cells[lo.id], b = f.cells[up.id];
        if (b && b.canvas) {
          const c = createCanvas(p.width, p.height), x = c.getContext('2d');
          if (a && a.canvas) x.drawImage(a.canvas, a.x, a.y);
          x.globalAlpha = up.opacity;
          x.globalCompositeOperation = up.blend;
          x.drawImage(b.canvas, b.x, b.y);
          f.cells[lo.id] = this.cellFromCanvas(c);
        }
        delete f.cells[up.id];
      }
      p.layers.splice(i, 1);
      this.li = i - 1;
    });
  },
  /* Put layer l (a group brings everything in it) into the group parentId (null: not in a group),
     just above layer `above`, or at the top of that group when above is null. */
  placeLayer(l, parentId, above = null, under = null) {
    const p = this.p, g = parentId ? p.layers.find((x) => x.id === parentId) : null;
    if (g && (g === l || this.isUnder(g, l))) { UI.toast('A group can’t go inside itself'); return; }
    // a neighbour deeper inside: use the group holding it at this level (e.g. above a group's top layer = above the group)
    const level = (x) => { while (x && (x.parent || null) !== (parentId || null)) x = this.groupOf(x); return x; };
    above = level(above); under = level(under);
    if (above === l || under === l) return;
    this.change(g ? 'Move into group' : 'Move layer', () => {
      p.layers.splice(p.layers.indexOf(l), 1);
      if (g) l.parent = g.id; else delete l.parent;
      // siblings keep their order by place in the list, so: just above `above`, just under `under`, or at the group's top
      const at = above ? p.layers.indexOf(above) + 1 : under ? p.layers.indexOf(under) : g ? p.layers.indexOf(g) : p.layers.length;
      p.layers.splice(at, 0, l);
      this.li = p.layers.indexOf(l);
    });
    this.li = this.p.layers.indexOf(l);
  },
  moveLayer(from, to) {
    const p = this.p;
    to = clamp(to, 0, p.layers.length - 1);
    if (from === to) return;
    this.change('Move layer', () => {
      const [l] = p.layers.splice(from, 1);
      p.layers.splice(to, 0, l);
      this.li = to;
    });
  },
  layerProp(layer, key, value) {
    layer[key] = value;
    this.layersRev++; this.rev++;
    this.markDirty();
    Bus.emit('layerprops');
    Stage.dirty();
  },

  /* canvas size. how: 'fit' (scale drawings so nothing is cut off), 'fill' (scale to fill, edges cut off),
     'keep' (drawings keep their size, lined up at anchor). Changing the shape drops the mode. */
  resizeCanvas(nw, nh, how, anchor = 'c') {
    const p = this.p;
    nw = clamp(Math.round(nw), 16, 8192); nh = clamp(Math.round(nh), 16, 8192);
    if (nw === p.width && nh === p.height) return;
    this.change('Resize canvas', () => {
      const m = Modes.of(p);
      if (m && !Modes.sameShape(m.w, m.h, nw, nh)) p.mode = null;
      this.resizeCells(nw, nh, how, anchor);
    });
  },
  /* Make the animation fit a mode (e.g. YouTube Shorts); the drawings are resized automatically. */
  setMode(id, how = 'fit') {
    const p = this.p, m = Modes.get(id);
    if (!m) return;
    this.change('Made for ' + m.name, () => {
      if (m.w !== p.width || m.h !== p.height) this.resizeCells(m.w, m.h, how, 'c');
      p.mode = id;
      p.settings.export.format = null; p.settings.export.scale = null; p.settings.export.target = 'project';
    });
  },
  resizeCells(nw, nh, how, anchor = 'c') {
    const p = this.p, ow = p.width, oh = p.height;
    const ax = anchor.includes('l') ? 0 : anchor.includes('r') ? 1 : 0.5;
    const ay = anchor.includes('t') ? 0 : anchor.includes('b') ? 1 : 0.5;
    if (how === 'scale') how = 'fit';
    if (how === 'crop') how = 'keep';
    const s = how === 'fill' ? Math.max(nw / ow, nh / oh) : how === 'fit' ? Math.min(nw / ow, nh / oh) : 1;
    const dx = how === 'keep' ? Math.round((nw - ow) * ax) : (nw - ow * s) / 2;
    const dy = how === 'keep' ? Math.round((nh - oh) * ay) : (nh - oh * s) / 2;
    const smooth = !Render.crisp(s);
    if (this.active) { this.compact(this.active); this.active = null; }
    const done = new Map(); // stretched drawings stay shared
    for (const f of p.frames) {
      for (const k in f.cells) {
        const cell = f.cells[k];
        if (done.has(cell)) { const n = done.get(cell); if (n) f.cells[k] = n; else delete f.cells[k]; continue; }
        if (!cell || !cell.canvas) { done.set(cell, null); delete f.cells[k]; continue; }
        const vector = MegaVector.resize(cell, nw, nh, s, dx, dy);
        if (vector !== undefined) {
          if (vector) f.cells[k] = vector; else delete f.cells[k];
          done.set(cell, vector);
          continue;
        }
        // only the drawing's own box is redrawn (fast even for long animations); parts outside the new canvas are cut off
        const rx = dx + cell.x * s, ry = dy + cell.y * s, rw = cell.canvas.width * s, rh = cell.canvas.height * s;
        const r = rectClip({ x: rx, y: ry, w: rw, h: rh }, nw, nh);
        if (!r) { done.set(cell, null); delete f.cells[k]; continue; }
        const c = createCanvas(r.w, r.h), x = c.getContext('2d');
        x.imageSmoothingEnabled = smooth;
        x.imageSmoothingQuality = 'high';
        x.drawImage(cell.canvas, rx - r.x, ry - r.y, rw, rh);
        f.cells[k] = new Cell(c, r.x, r.y);
        done.set(cell, f.cells[k]);
      }
      f.v++;
    }
    // Characters move and scale with the drawings.
    for (const l of p.layers) if (BoneRig.is(l.rig)) BoneRig.resize(l.rig, s, dx, dy);
    else if (l.rig) {
      const pl = l.rig.place;
      l.rig.place = { x: dx + pl.x * s, y: dy + pl.y * s, s: pl.s * s };
    }
    for (const l of p.layers) if (l.deform) MegaDeform.resize(l, s, dx, dy);
    p.width = nw; p.height = nh;
    Stage.setupDoc();
  },
};

/* ---------- undo / redo ---------- */
const History = {
  undos: [], redos: [], bytes: 0, MAX_STEPS: 120, MAX_BYTES: 400 * 1024 * 1024,
  push(e) {
    e.bytes = e.bytes || 0;
    for (const r of this.redos) this.bytes -= r.bytes;
    this.redos = [];
    this.undos.push(e);
    this.bytes += e.bytes;
    while (this.undos.length > this.MAX_STEPS || (this.bytes > this.MAX_BYTES && this.undos.length > 1)) this.bytes -= this.undos.shift().bytes;
    Bus.emit('history');
  },
  undo() {
    if (Player.playing) Player.stop();
    if (Selection.floating) { Selection.cancel(); return; }
    Tools.cancelActive();
    const e = this.undos.pop();
    if (!e) return;
    e.undo();
    this.redos.push(e);
    Bus.emit('history');
    UI.toast('Undo: ' + e.label, 1000);
  },
  redo() {
    if (Player.playing) Player.stop();
    if (Selection.floating) Selection.commit();
    Tools.cancelActive();
    const e = this.redos.pop();
    if (!e) return;
    e.redo();
    this.undos.push(e);
    Bus.emit('history');
    UI.toast('Redo: ' + e.label, 1000);
  },
  clear() { this.undos = []; this.redos = []; this.bytes = 0; Bus.emit('history'); },
};

/* Record a pixel change to one cell (before/after ImageData of the changed rectangle). */
function pushPatch(label, frame, layer, cell, rect, before, after) {
  const apply = (img) => {
    const fi = Doc.p.frames.indexOf(frame), li = Doc.p.layers.indexOf(layer);
    if (fi >= 0 && li >= 0) Doc.go(fi, li);
    Doc.activate(cell);
    cell.canvas.getContext('2d').putImageData(img, rect.x, rect.y);
    Doc.touch(cell, frame);
  };
  History.push({ label, bytes: before.data.length + after.data.length, undo: () => apply(before), redo: () => apply(after) });
}
/* One undo step for pixel changes on several layers of one frame (a lasso over a closed group).
   list: [{ layer, cell, r, before, after }], top layer last. */
function pushPatches(label, frame, list) {
  if (list.length === 1) { const q = list[0]; pushPatch(label, frame, q.layer, q.cell, q.r, q.before, q.after); return; }
  const apply = (key) => {
    const fi = Doc.p.frames.indexOf(frame), li = Doc.p.layers.indexOf(list[list.length - 1].layer);
    if (fi >= 0 && li >= 0) Doc.go(fi, li);
    for (const q of list) {
      Doc.activate(q.cell);
      q.cell.canvas.getContext('2d').putImageData(q[key], q.r.x, q.r.y);
      Doc.touch(q.cell, frame);
    }
  };
  History.push({ label, bytes: list.reduce((a, q) => a + q.before.data.length + q.after.data.length, 0), undo: () => apply('before'), redo: () => apply('after') });
}
