'use strict';
/* Characters (Luke, 2026-12-06): "a character save menu on the bar to the right".
   - The Characters button at the bottom of the right-hand bar lists your characters.
   - New character opens the character maker: a drawing of its own with its own layers. Every tool works there,
     and "Rig it" opens the Character Rigger on it. Done saves it and goes back to the animation; "Put it in" also
     adds it to the animation.
   - Put it in: the character comes into the animation with ALL its layers as layers of their own (in a group named
     after it, just above the layer you are on), on this frame. A character drawn on several frames fills that many
     frames from here, adding frames at the end if needed.
   - Save one from here: a group or layer of this animation becomes a character (as it looks on this frame).
   A character is stored like an animation (DB, flag `character: true`), so it autosaves and has undo, layers and
   rigs; the gallery doesn't list them. Characters saved the old way (RigLibrary, database 'bipadipa-characters')
   are moved over the first time the list opens. */
const Characters = {
  /* While making a character: the animation to go back to { id }. Kept for this session, so it survives the app
     reloading itself (an update on Windows reopens the character). */
  get back() { try { return JSON.parse(sessionStorage.getItem('bipadipa-character-back')); } catch (_) { return null; } },
  set back(v) { try { if (v) sessionStorage.setItem('bipadipa-character-back', JSON.stringify(v)); else sessionStorage.removeItem('bipadipa-character-back'); } catch (_) { /* no storage: Done goes to the gallery */ } },

  init() {
    this.button = h('button', { class: 'qs-chars', title: 'Characters: make them, keep them, put them in', 'aria-label': 'Characters',
      onclick: (e) => this.panel(e.currentTarget) }, icon('characters'), h('span', null, 'Characters'));
    // the top bar while making a character
    this.putBtn = h('button', { class: 'chip', onclick: () => this.done(true) }, icon('plus'), h('span', { class: 'lb-t' }, 'Put it in'));
    this.bar = h('div', { class: 'char-bar hidden', role: 'group', 'aria-label': 'Making a character' },
      h('span', { class: 'cb-t', title: 'You are making a character' }, icon('figure'), h('b', null, 'Character')),
      h('button', { class: 'chip', title: 'Give it bones in the Character Rigger', onclick: () => this.rigIt() }, icon('figure'), h('span', { class: 'lb-t' }, 'Rig it')),
      this.putBtn,
      h('button', { class: 'primary', onclick: () => this.done(false) }, icon('check'), h('span', null, 'Done')));
    $('#btn-menu').before(this.bar); // where Export is (Export is hidden while making a character)
    Bus.on('project', () => this.sync());
  },
  /* The editor shows the character maker's bar while the open drawing is a character. */
  sync() {
    const on = !!(Doc.p && Doc.p.character);
    $('#editor').classList.toggle('charmode', on);
    this.bar.classList.toggle('hidden', !on);
    this.button.classList.toggle('hidden', on);
    if (on) {
      this.putBtn.classList.toggle('hidden', !this.back);
      this.putBtn.title = this.back ? 'Save it and put it in the animation' : '';
    }
    SideBar.render();
  },
  making() { return !!(Doc.p && Doc.p.character); },

  /* ---------- the list ---------- */
  async list() {
    await this.moveOldOnes();
    const all = (await DB.listIndex()).filter((it) => it.character);
    return all.sort((a, b) => b.modified - a.modified);
  },
  /* The list, from anywhere (the Rig tool's settings): next to the Characters button when it shows. */
  open() {
    const b = this.button, r = b.getBoundingClientRect();
    this.panel(r.width ? b : { x: Math.max(8, innerWidth / 2 - 160), y: 80 });
  },
  async panel(anchor) {
    if (UI.floatOpenFor(anchor)) { UI.closeFloat(); return; }
    const grid = h('div', { class: 'ch-grid' });
    const pop = UI.popover(anchor, h('div', { class: 'ch-pop' },
      h('div', { class: 'ch-head' }, h('b', null, 'Characters')),
      h('div', { class: 'ch-actions' },
        h('button', { class: 'primary small', onclick: () => { UI.closeFloat(); this.create(); } }, icon('plus'), 'New character'),
        h('button', { class: 'btn small', title: 'Keep a group or a layer of this animation as a character', onclick: (e) => this.saveMenu(e.currentTarget) }, icon('download'), 'Save one from here')),
      grid), 'ch-float');
    let all = [];
    try { all = await this.list(); } catch (e) { grid.append(h('p', { class: 'ch-empty' }, 'Your characters could not be opened: ' + e.message)); return; }
    if (!pop.el.isConnected) return;
    if (!all.length) { grid.append(h('p', { class: 'ch-empty' }, 'No characters yet. Make one with New character, or keep one from this animation with Save one from here.')); return; }
    for (const it of all) {
      const img = h('img', { alt: '' });
      DB.getThumb(it.id).then((blob) => { if (blob) { const u = URL.createObjectURL(blob); img.onload = () => URL.revokeObjectURL(u); img.src = u; } }).catch(() => {});
      const card = h('button', { class: 'ch-card', title: it.name, onclick: () => this.cardMenu(card, it) }, h('span', { class: 'ch-thumb' }, img), h('span', { class: 'ch-name' }, it.name));
      grid.append(card);
    }
  },
  cardMenu(anchor, it) {
    UI.menu(anchor, [
      { label: 'Put it in this animation', icon: 'plus', onClick: () => this.putIn(it.id) },
      { label: 'Change it', icon: 'edit', onClick: () => this.edit(it.id) },
      { label: 'Rename', icon: 'text', onClick: async () => { const n = await UI.prompt('Rename character', it.name); if (n) { await DB.renameProject(it.id, n); UI.toast('Renamed to ' + n); } } },
      { label: 'Make a copy', icon: 'duplicate', onClick: async () => { await DB.duplicateProject(it.id, it.name + ' copy'); UI.toast('Copied: ' + it.name + ' copy'); } },
      '-',
      { label: 'Delete', icon: 'trash', danger: true, onClick: async () => {
        if (!(await UI.confirm('Delete character?', `"${it.name}" will be removed from your characters. Animations it was put into keep their copy.`, 'Delete', true))) return;
        await DB.deleteProject(it.id);
        UI.toast('Deleted ' + it.name);
      } },
    ]);
  },

  /* ---------- making and changing ---------- */
  async nextName() {
    const names = new Set((await DB.listIndex().catch(() => [])).filter((it) => it.character).map((it) => it.name));
    let n = 1;
    while (names.has('Character ' + n)) n++;
    return 'Character ' + n;
  },
  /* Leave the animation (saved) and remember it, to come back to it. */
  async leave() {
    Player.stop();
    if (Rigger.isOpen()) Rigger.close();
    if (Selection.floating) Selection.commit();
    Tools.cancelActive();
    UI.closeFloat();
    if (!(await Saver.save())) { UI.toast('Saving did not work, so the animation stays open'); return false; }
    if (Doc.p && !Doc.p.character) this.back = { id: Doc.p.id };
    AudioEngine.reset();
    Doc.close();
    return true;
  },
  async create() {
    const name = await UI.prompt('New character', await this.nextName(), 'Make it');
    if (!name) return;
    const from = Doc.p;
    const W = from ? from.width : 1080, H = from ? from.height : 1080; // the same size as the animation it goes into
    if (!(await this.leave())) return;
    const p = Doc.create({ name, width: W, height: H, fps: from ? from.fps : 12, bg: '#ffffff' });
    p.character = true;
    Saver.savedAudio = new Set();
    Editor.start(p, 0, 0);
    Doc.markDirty();
    Saver.save();
    UI.toast('Draw your character. Give each body part its own layer, then press Rig it if it should move.', 4200);
  },
  async edit(id) {
    if (Doc.p && Doc.p.id === id) return;
    if (!(await this.leave())) return;
    await Editor.open(id);
    if (!Doc.p) await this.goBack();
  },
  /* Done: save the character, go back to the animation (and put it in). */
  async done(putIn = false) {
    if (!this.making()) return;
    const id = Doc.p.id;
    Player.stop();
    if (Rigger.isOpen()) Rigger.close();
    if (Selection.floating) Selection.commit();
    Tools.cancelActive();
    UI.closeFloat();
    if (!(await Saver.save())) { UI.toast('Saving did not work, so the character stays open'); return; }
    AudioEngine.reset();
    Doc.close();
    await this.goBack();
    if (putIn && Doc.p && !Doc.p.character) await this.putIn(id);
  },
  async goBack() {
    const back = this.back;
    this.back = null;
    if (back) {
      await Editor.open(back.id);
      if (Doc.p) return;
    }
    Gallery.show();
  },
  rigIt() {
    const p = Doc.p;
    if (!p) return;
    const rigged = p.layers.find((l) => l.kind === 'group' && BoneRig.is(l.rig));
    const tops = p.layers.filter((l) => !l.parent);
    if (rigged) Rigger.open(rigged);
    else if (tops.length === 1 && tops[0].kind === 'group') Rigger.open(tops[0]);
    else Rigger.open();
  },

  /* ---------- putting one in ---------- */
  async putIn(id) {
    const p = Doc.p;
    if (!p) return;
    if (p.id === id) { UI.toast('That is the character you are making'); return; }
    if (Selection.floating) Selection.commit();
    let src;
    try { src = await this.read(id); } catch (e) { UI.alert('Could not read that character', e.message); return; }
    if (!src.layers.length) { UI.toast('That character is empty'); return; }
    if (Doc.p !== p) return;
    // a character made for another size is fitted into this drawing, in the middle
    const same = src.width === p.width && src.height === p.height;
    const k = same ? 1 : Math.min(p.width / src.width, p.height / src.height);
    const dx = same ? 0 : (p.width - src.width * k) / 2, dy = same ? 0 : (p.height - src.height * k) / 2;
    // a plain character goes onto your layers in order (Luke); a rigged one keeps its own group (below)
    if (!src.layers.some((l) => l.rig)) { this.putPlain(src, k, dx, dy); return; }
    const idMap = new Map(src.layers.map((l) => [l.id, uid()]));
    const frameIds = src.frames.map((_, n) => null);
    const layers = src.layers.map((l) => {
      const n = { ...Doc.newLayer(l.name), ...l, id: idMap.get(l.id), parent: l.parent ? idMap.get(l.parent) || null : null };
      if (n.attach) n.attach = idMap.get(n.attach) || '';
      return n;
    });
    // its rigs: their own id, keys moved to the frames they land on, and fitted when the size differs
    for (const l of layers) {
      if (!l.rig) continue;
      l.rig.id = uid();
      if (k !== 1 || dx || dy) {
        if (BoneRig.is(l.rig)) BoneRig.resize(l.rig, k, dx, dy);
        else if (l.rig.place) { const pl = l.rig.place; l.rig.place = { s: pl.s * k, x: pl.x * k + dx, y: pl.y * k + dy }; }
      }
    }
    // one item at the top (a group, or a lone layer) or a group named after the character holding them all
    const tops = layers.filter((l) => !l.parent);
    let top;
    if (tops.length === 1) {
      top = tops[0];
      if (/^(Layer|Group) \d+$/.test(top.name)) top.name = src.name;
    } else {
      top = { ...Doc.newGroup(src.name), open: true };
      for (const l of tops) l.parent = top.id;
      layers.push(top);
    }
    const name = src.name, fi = Doc.fi;
    Doc.change('Put in ' + name, () => {
      while (p.frames.length < fi + src.frames.length) p.frames.push(Doc.newFrame());
      const made = new Map(); // a drawing stretched over frames stays one drawing
      src.frames.forEach((sf, n) => {
        const f = p.frames[fi + n];
        frameIds[n] = f.id;
        for (const lid in sf.cells) {
          const nid = idMap.get(lid), d = sf.cells[lid];
          if (!nid || !d) continue;
          let cell = made.get(d);
          if (!cell) {
            let c = d.canvas, x = d.x * k + dx, y = d.y * k + dy;
            if (k !== 1) {
              c = createCanvas(Math.max(1, Math.round(d.canvas.width * k)), Math.max(1, Math.round(d.canvas.height * k)));
              const cx = c.getContext('2d'); cx.imageSmoothingQuality = 'high'; cx.drawImage(d.canvas, 0, 0, c.width, c.height);
            } else c = copyCanvas(d.canvas);
            cell = new Cell(c, Math.round(x), Math.round(y));
            made.set(d, cell);
          }
          f.cells[nid] = cell;
          if (sf.once && sf.once[lid]) f.once = { ...(f.once || {}), [nid]: true };
        }
      });
      for (const l of layers) {
        if (!l.rig || !l.rig.keys) continue;
        const keys = {};
        src.frames.forEach((sf, n) => { if (l.rig.keys[sf.id]) keys[frameIds[n]] = l.rig.keys[sf.id]; });
        l.rig.keys = keys;
      }
      // just above the layer you are on (above its whole group, if it is in one)
      const cur = p.layers[Doc.li], anc = cur ? Doc.ancestors(cur) : [];
      const outer = anc.length ? anc[anc.length - 1] : cur;
      const at = outer ? p.layers.indexOf(outer) + 1 : p.layers.length;
      p.layers.splice(at, 0, ...layers);
    });
    Doc.go(Doc.fi, p.layers.indexOf(top));
    const rigged = layers.some((l) => l.rig);
    if (rigged) { Rig.sel = null; Rig.changed(); }
    Timeline.rebuild();
    const count = layers.filter((l) => l.kind !== 'group').length;
    UI.toast(`Put in ${name}: ${count} layer${count === 1 ? '' : 's'}` + (src.frames.length > 1 ? `, ${src.frames.length} frames` : '') + (rigged ? '. Pose it with the Rig tool.' : ''), 3400);
  },
  /* A character without a rig: its top layer goes onto the layer you are on, its next layer onto the layer below
     that, and so on (Luke: "if it is on top of a layer then it is on top"). Layers are made under the last one when
     there are not enough. Its drawings land on top of what is already there. p.layers is bottom first. */
  putPlain(src, k, dx, dy) {
    const p = Doc.p, fi = Doc.fi, name = src.name;
    const parts = src.layers.filter((l) => l.kind !== 'group').reverse(); // top first
    if (!parts.length) { UI.toast('That character is empty'); return; }
    const cur = p.layers[Doc.li];
    const free = (l) => l.kind !== 'group' && !Doc.ancestors(l).some((g) => g.rig) && !l.rig;
    const scaled = new Map();
    const pic = (d) => {
      let s = scaled.get(d);
      if (!s) {
        let c;
        if (k !== 1) {
          c = createCanvas(Math.max(1, Math.round(d.canvas.width * k)), Math.max(1, Math.round(d.canvas.height * k)));
          const cx = c.getContext('2d'); cx.imageSmoothingQuality = 'high'; cx.drawImage(d.canvas, 0, 0, c.width, c.height);
        } else c = d.canvas;
        s = { c, x: Math.round(d.x * k + dx), y: Math.round(d.y * k + dy) };
        scaled.set(d, s);
      }
      return s;
    };
    // drawing on top of a cell gives a new cell (a held drawing is shared by its frames and must not change)
    const onto = (old, s) => {
      if (!old || !old.canvas) return new Cell(copyCanvas(s.c), s.x, s.y);
      const x0 = Math.min(old.x, s.x), y0 = Math.min(old.y, s.y);
      const x1 = Math.max(old.x + old.canvas.width, s.x + s.c.width), y1 = Math.max(old.y + old.canvas.height, s.y + s.c.height);
      const c = createCanvas(x1 - x0, y1 - y0), cx = c.getContext('2d');
      cx.drawImage(old.canvas, old.x - x0, old.y - y0);
      cx.drawImage(s.c, s.x - x0, s.y - y0);
      return new Cell(c, x0, y0);
    };
    let made = 0;
    if (Doc.active) { Doc.compact(Doc.active); Doc.active = null; }
    Doc.change('Put in ' + name, () => {
      // your layers from the one you are on downwards
      const start = cur ? p.layers.indexOf(cur) : p.layers.length - 1;
      const targets = [];
      for (let i = start; i >= 0 && targets.length < parts.length; i--) if (free(p.layers[i])) targets.push(p.layers[i]);
      while (targets.length < parts.length) {
        const last = targets[targets.length - 1];
        const at = last ? p.layers.indexOf(last) : 0;
        const l = { ...Doc.newLayer(parts[targets.length].name || 'Layer'), parent: last ? last.parent || null : null };
        p.layers.splice(at, 0, l);
        targets.push(l); made++;
      }
      while (p.frames.length < fi + src.frames.length) p.frames.push(Doc.newFrame());
      const done = new Map(); // a drawing held over frames stays one drawing
      src.frames.forEach((sf, n) => {
        const f = p.frames[fi + n];
        parts.forEach((part, j) => {
          const d = sf.cells[part.id];
          if (!d) return;
          const t = targets[j], old = f.cells[t.id], key = d;
          const hit = done.get(key);
          if (hit && hit.old === old) { f.cells[t.id] = hit.cell; return; }
          const cell = onto(old, pic(d));
          done.set(key, { old, cell });
          f.cells[t.id] = cell;
        });
        f.v++;
      });
      if (cur) Doc.li = p.layers.indexOf(cur);
    });
    Timeline.rebuild();
    UI.toast(`Put in ${name} on ${parts.length} layer${parts.length === 1 ? '' : 's'}` + (made ? ` (${made} new)` : '') +
      (src.frames.length > 1 ? `, ${src.frames.length} frames` : ''), 3400);
  },
  /* A stored character: { name, width, height, layers (rigs read), frames: [{ id, cells: { layerId: {canvas, x, y} } }] }.
     A stretched drawing is the same object on each of its frames. */
  async read(id) {
    const { meta, cells } = await DB.loadProject(id);
    const pics = new Map();
    for (const [cid, rec] of cells) {
      try { pics.set(cid, { canvas: await blobToCanvas(rec.blob), x: rec.x, y: rec.y }); } catch (e) { console.warn('A drawing of the character was skipped', e); }
    }
    const layers = [];
    for (const l of meta.layers) {
      const n = { ...l };
      if (n.rig) { try { n.rig = await Rig.fromData(n.rig); } catch (e) { console.warn('A character rig could not be read', e); delete n.rig; } }
      layers.push(n);
    }
    const ids = new Set(layers.map((l) => l.id));
    const frames = meta.frames.map((fm) => {
      const f = { id: fm.id, cells: {}, once: { ...(fm.once || {}) } };
      for (const lid in fm.cells) if (ids.has(lid) && pics.has(fm.cells[lid])) f.cells[lid] = pics.get(fm.cells[lid]);
      return f;
    });
    // a character's empty frames at the end don't count
    while (frames.length > 1 && !Object.keys(frames[frames.length - 1].cells).length) frames.pop();
    return { name: meta.name, width: meta.width, height: meta.height, layers, frames };
  },

  /* ---------- keeping one from this animation ---------- */
  saveMenu(anchor) {
    const p = Doc.p;
    if (!p || p.character) { UI.toast('Open an animation first'); return; }
    const drawn = (l) => { const c = Doc.shownCell(Doc.frame, l); return !!(c && c.canvas && trimBounds(c.canvas)); };
    const groups = p.layers.filter((l) => l.kind === 'group' && Doc.partsOf(l).some(drawn) && !Doc.riggedGroupOf(Doc.groupOf(l) || {})).reverse();
    const singles = p.layers.filter((l) => l.kind !== 'group' && !Doc.riggedGroupOf(l) && (drawn(l) || l.rig)).reverse();
    if (!groups.length && !singles.length) { UI.toast('Nothing is drawn on this frame yet'); return; }
    UI.menu(anchor, [
      ...groups.map((g) => ({ label: `${g.name} (${BoneRig.is(g.rig) ? 'character' : 'group'}, ${Doc.partsOf(g).length} layers)`, icon: BoneRig.is(g.rig) ? 'figure' : 'folder', onClick: () => this.saveLayer(g) })),
      groups.length && singles.length ? '-' : null,
      ...singles.map((l) => ({ label: `${l.name} (one layer)`, icon: 'layers', onClick: () => this.saveLayer(l) })),
    ]);
  },
  /* Keep a group (with everything in it) or one layer as a character, as it looks on this frame. */
  async saveLayer(layer, askName = true) {
    const p = Doc.p;
    if (!p) return null;
    const name = askName ? await UI.prompt('Save as a character', layer.name, 'Save') : layer.name;
    if (!name) return null;
    const list = layer.kind === 'group' ? p.layers.filter((l) => l === layer || Doc.isUnder(l, layer)) : [layer];
    const c = Doc.create({ name, width: p.width, height: p.height, fps: p.fps, bg: '#ffffff' });
    c.character = true;
    const idMap = new Map(list.map((l) => [l.id, uid()]));
    const frame = Doc.newFrame();
    c.frames = [frame];
    c.layers = list.map((l) => {
      const n = { ...l, id: idMap.get(l.id), parent: l === layer ? null : idMap.get(l.parent) || null };
      if (n.attach) n.attach = idMap.get(n.attach) || '';
      if (l.rig) { n.rig = Rig.clone(l.rig); n.rig.keys = {}; } // as drawn (no poses)
      if (l.kind !== 'group') {
        const cell = Doc.riggedGroupOf(l) ? Doc.shownCell(Doc.frame, l) : Doc.frame.cells[l.id];
        if (cell && cell.canvas) frame.cells[n.id] = new Cell(copyCanvas(cell.canvas), cell.x, cell.y);
      }
      return n;
    });
    if (c.layers.length === 1 && c.layers[0].kind !== 'group' && /^Layer \d+$/.test(c.layers[0].name)) c.layers[0].name = name;
    try { await this.store(c); } catch (e) { UI.alert('Could not save the character', e.message); return null; }
    UI.toast(`"${name}" is in your characters (the Characters button on the right).`, 3200);
    return c.id;
  },

  /* Save a character that is not the open drawing (made from this animation, or moved over from the old list). */
  async store(c) {
    const cellRecs = [], frames = [], stored = new Map();
    for (const f of c.frames) {
      const refs = {};
      for (const l of c.layers) {
        const cell = f.cells[l.id];
        if (!cell || !cell.canvas) continue;
        if (!stored.has(cell)) {
          const b = trimBounds(cell.canvas);
          stored.set(cell, !!b);
          if (b) cellRecs.push([cell.id, { x: cell.x + b.x, y: cell.y + b.y, blob: await canvasToBlob(cropCanvas(cell.canvas, b.x, b.y, b.w, b.h)) }]);
        }
        if (stored.get(cell)) refs[l.id] = cell.id;
      }
      const once = f.once ? Object.keys(f.once).filter((id) => f.once[id] && refs[id]) : [];
      frames.push(once.length ? { id: f.id, hold: f.hold, cells: refs, once: Object.fromEntries(once.map((id) => [id, true])) } : { id: f.id, hold: f.hold, cells: refs });
    }
    const meta = Doc.serialize(frames, c, 0, 0);
    const index = { id: c.id, name: c.name, width: c.width, height: c.height, fps: c.fps, mode: null, frames: c.frames.length, created: c.created, modified: c.modified, character: true };
    await DB.saveProject(c.id, { index, meta, cells: cellRecs, audio: [], thumb: await this.thumb(c) });
  },
  /* A picture of a character (its first frame, as drawn, no background) for the list. */
  async thumb(c) {
    const s = Math.min(1, 360 / Math.max(c.width, c.height)), t = createCanvas(Math.max(1, Math.round(c.width * s)), Math.max(1, Math.round(c.height * s)));
    const x = t.getContext('2d'), f = c.frames[0], byId = new Map(c.layers.map((l) => [l.id, l]));
    x.setTransform(s, 0, 0, s, 0, 0);
    for (const l of c.layers) {
      if (l.kind === 'group' || !f || !f.cells[l.id] || !f.cells[l.id].canvas) continue;
      let shown = l.visible !== false, a = l.opacity ?? 1;
      for (let g = byId.get(l.parent); g; g = byId.get(g.parent)) { shown = shown && g.visible !== false; a *= g.opacity ?? 1; }
      if (!shown) continue;
      x.globalAlpha = a;
      x.drawImage(f.cells[l.id].canvas, f.cells[l.id].x, f.cells[l.id].y);
    }
    return canvasToBlob(t, 'image/png');
  },

  /* ---------- characters saved the old way ---------- */
  async moveOldOnes() {
    if (this.moved) return;
    this.moved = true;
    let old = [];
    try { old = (await RigLibrary.run('readonly', (s) => s.getAll())) || []; } catch (e) { return; }
    for (const rec of old) {
      try {
        const c = await this.fromOld(rec);
        if (!c) continue;
        await this.store(c);
        await RigLibrary.run('readwrite', (s) => s.delete(rec.id)); // only once it is safely saved the new way
      } catch (e) { console.warn('A saved character could not be moved to Characters', e); }
    }
  },
  async fromOld(rec) {
    const name = rec.name || 'Character';
    const make = (box) => {
      const W = Math.max(64, Math.ceil(box.w * 1.3)), H = Math.max(64, Math.ceil(box.h * 1.3));
      const c = Doc.create({ name, width: W, height: H, fps: 12, bg: '#ffffff' });
      c.character = true;
      if (rec.saved) c.created = c.modified = rec.saved;
      return { c, dx: Math.round((W - box.w) / 2 - box.x), dy: Math.round((H - box.h) / 2 - box.y) };
    };
    if (rec.data && rec.data.kind === 'bones') {
      const rig = await BoneRig.fromData(rec.data), parts = rig.legacy || [];
      if (!parts.length) return null;
      const { c, dx, dy } = make(BoneRig.restBox(rig));
      rig.id = uid(); rig.name = name; rig.keys = {}; rig.legacy = null;
      BoneRig.resize(rig, 1, dx, dy);
      const g = { ...Doc.newGroup(name), open: false, rig };
      c.layers = [...parts.map((pt) => {
        const l = { ...Doc.newLayer(pt.name), parent: g.id, visible: pt.visible !== false, bindTo: pt.bindTo || '', role: pt.role || '' };
        c.frames[0].cells[l.id] = new Cell(pt.c, Math.round(pt.x + dx), Math.round(pt.y + dy));
        return l;
      }), g];
      return c;
    }
    const rig = await Rig.fromData(rec.data);
    if (!rig.parts || !rig.parts.length) return null;
    const { c, dx, dy } = make(RigLibrary.oldBox(rig));
    rig.id = uid(); rig.name = name; rig.keys = {};
    if (rig.place) rig.place = { ...rig.place, x: rig.place.x + dx, y: rig.place.y + dy };
    c.layers = [{ ...Doc.newLayer(name), rig }];
    return c;
  },
};
