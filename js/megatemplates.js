'use strict';

// Clips store finished drawings per exposure. Live rigs, camera motion and effects are sampled
// using the project renderer. The shelf is separate from the gallery and Characters database.
const MegaTemplates = {
  async storage() {
    if (this.db) return this.db;
    this.db = new Promise((resolve, reject) => {
      const r = indexedDB.open('bipadipa-mega-clips', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('cards', { keyPath: 'id' });
        r.result.createObjectStore('clips', { keyPath: 'id' });
      };
      r.onsuccess = () => {
        const db = r.result;
        db.onversionchange = () => { db.close(); this.db = null; };
        resolve(db);
      };
      r.onerror = () => reject(r.error);
    }).catch((e) => { this.db = null; throw e; });
    return this.db;
  },

  async read(store, id) {
    const db = await this.storage();
    return new Promise((resolve, reject) => {
      const os = db.transaction(store).objectStore(store), req = id ? os.get(id) : os.getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  },

  async write(id, clip = null, card = null) {
    const db = await this.storage();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['cards', 'clips'], 'readwrite');
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('Clip storage is unavailable.'));
      if (clip) { tx.objectStore('clips').put(clip); tx.objectStore('cards').put(card); }
      else { tx.objectStore('clips').delete(id); tx.objectStore('cards').delete(id); }
    });
  },

  // One posed rig becomes one drawing track. Plain groups contribute their visible drawing layers.
  tracks(scope) {
    const root = Doc.p.layers.find((l) => l.id === scope);
    if (scope !== 'all' && !root) return [];
    return Doc.p.layers.flatMap((layer) => {
      const ancestors = Doc.ancestors(layer);
      if ((root && layer !== root && !ancestors.includes(root)) || !layer.visible ||
          ancestors.some((g) => !g.visible || g.rig) || (Doc.isGroup(layer) && !layer.rig)) return [];
      const simple = !layer.rig && !layer.deform && !MegaNetwork.pegChain(layer).some((row) => row.peg) &&
        !layer.particles && !Object.values(layer.fx || {}).some((fx) => fx && fx.on);
      const opacity = simple ? ancestors.reduce((a, g) => a * g.opacity, layer.opacity) : 1;
      return [{ layer, simple, opacity, name: layer.name, blend: layer.blend || 'source-over' }];
    });
  },

  async capture({ name, scope, first, last, camera }, update) {
    const p = Doc.p;
    if (!p || !Mega.on()) return;
    if (!name.trim()) throw new Error('Give the clip a name.');
    if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last >= p.frames.length || last < first)
      throw new Error('Choose a frame range within this scene.');
    const tracks = camera ? [{ name: 'Camera view', blend: 'source-over', opacity: 1 }] : this.tracks(scope);
    if (!tracks.length) throw new Error('Choose a visible drawing or group for this clip.');
    const rev = Doc.rev, modified = p.modified;
    const stillHere = () => {
      if (Doc.p !== p || !Mega.on() || Doc.rev !== rev || p.modified !== modified || update.cancelled)
        throw new Error('Capture stopped.');
    };
    const id = uid(), images = [], frames = [], known = new Map();
    const surface = createCanvas(p.width, p.height), ctx = surface.getContext('2d', { willReadFrequently: true });
    const thumbScale = Math.min(1, 170 / Math.max(p.width, p.height));
    const thumb = createCanvas(p.width * thumbScale, p.height * thumbScale), tx = thumb.getContext('2d');
    tx.scale(thumbScale, thumbScale);
    let preview = '', units = 0;

    for (let i = first; i <= last; i++) {
      stillHere();
      const frame = p.frames[i], refs = [];
      update.set((i - first) / (last - first + 1), 'Frame ' + (i + 1) + ' of ' + (last + 1));
      for (const t of tracks) {
        let x = 0, y = 0, cell = null, source;
        if (t.simple) {
          cell = frame.cells[t.layer.id];
          if (!cell || !cell.canvas || !t.opacity) { refs.push(null); continue; }
          source = cell.canvas; x = cell.x; y = cell.y;
        } else {
          ctx.clearRect(0, 0, surface.width, surface.height);
          Render.drawLayers(ctx, frame, null, t.layer || null, { fi: i, cam: camera });
          source = surface;
        }
        if (!preview) {
          tx.globalCompositeOperation = t.blend; tx.globalAlpha = t.opacity;
          tx.drawImage(source, x, y);
        }
        if (cell && known.has(cell)) { refs.push(known.get(cell)); continue; }
        const bounds = trimBounds(source);
        let ref = null;
        if (bounds) {
          const bitmap = cropCanvas(source, bounds.x, bounds.y, bounds.w, bounds.h);
          ref = images.length;
          images.push({ x: x + bounds.x, y: y + bounds.y, blob: await canvasToBlob(bitmap) });
        }
        if (cell) known.set(cell, ref);
        refs.push(ref);
      }
      if (!preview && trimBounds(thumb)) preview = thumb.toDataURL('image/png');
      const hold = Math.max(1, frame.hold || 1);
      frames.push({ refs, hold }); units += hold;
      // Let the progress UI and cancellation run even for long stretches of one drawing.
      if ((i - first) % 8 === 0) await new Promise((done) => setTimeout(done, 0));
    }
    stillHere();
    if (!images.length) throw new Error('There are no visible drawings in this frame range.');
    const layers = tracks.map(({ name, blend, opacity }) => ({ name, blend, opacity }));
    const card = { id, name: name.trim(), created: Date.now(), count: frames.length, layers: layers.length, seconds: units / p.fps, preview };
    await this.write(id, { id, name: card.name, width: p.width, height: p.height, fps: p.fps, frames, images, layers }, card);
    return card;
  },

  // The first destination tick at or after a source drawing changes is its exposure boundary.
  // This also handles scenes running at a different frame rate from the clip.
  exposures(clip, fps) {
    const runs = [];
    let sourceTime = 0, previousEnd = 0;
    for (const frame of clip.frames) {
      sourceTime += frame.hold;
      const end = Math.ceil(sourceTime * fps / clip.fps);
      if (end === previousEnd) continue;
      const previous = runs[runs.length - 1];
      if (previous && frame.refs.every((ref, i) => ref === previous.refs[i])) previous.end = end;
      else runs.push({ refs: frame.refs, end });
      previousEnd = end;
    }
    return runs;
  },

  // An existing hold can straddle a change of drawing or the end of the clip.
  timingConflict(runs, start) {
    let run = 0, elapsed = 0;
    for (let i = start; i < Doc.p.frames.length && run < runs.length; i++) {
      elapsed += Doc.p.frames[i].hold;
      if (elapsed > runs[run].end) return i;
      if (elapsed === runs[run].end) run++;
    }
    return -1;
  },

  chooseTiming(conflict) {
    return new Promise((resolve) => {
      const choice = (label, description, value) => h('button', { class: 'btn mtpl-timing-choice', onclick: () => dialog.close(value) },
        h('strong', null, label), h('span', null, description));
      const dialog = UI.modal({ title: 'Place clip over a held frame', cls: 'mtpl-modal', body: h('div', { class: 'mtpl-pane' },
        h('p', { class: 'mg-note' }, 'Frame ' + (conflict + 1) + ' is held across a change in this clip or past its end.'),
        choice('Insert clip time', 'Add new frames before the playhead at this scene’s frame rate. Existing drawings move later. Sounds keep their time.', 'insert'),
        choice('Use existing holds', 'Overlay the clip on the scene. Each held frame shows the drawing sampled at its start.', 'sample')),
        buttons: [{ label: 'Cancel' }], onClose: resolve });
    });
  },

  async place(id, update) {
    const p = Doc.p;
    if (!p || !Mega.on()) return;
    const start = Doc.fi, anchor = Doc.layer, rev = Doc.rev;
    const check = () => {
      if (update.cancelled || p !== Doc.p || !Mega.on() || rev !== Doc.rev || Doc.fi !== start || anchor !== Doc.layer)
        throw new Error('Placement stopped.');
    };
    const clip = await this.read('clips', id);
    check();
    if (!clip) throw new Error('This clip was removed from the shelf.');
    const runs = this.exposures(clip, p.fps), conflict = this.timingConflict(runs, start);
    const timing = conflict < 0 ? 'sample' : await this.chooseTiming(conflict);
    if (!timing) return null;
    check();
    const scale = Math.min(p.width / clip.width, p.height / clip.height);
    const dx = (p.width - clip.width * scale) / 2, dy = (p.height - clip.height * scale) / 2;
    const cells = [];
    for (const image of clip.images) {
      check();
      const original = await blobToCanvas(image.blob);
      let bitmap = original;
      if (scale !== 1) {
        bitmap = createCanvas(original.width * scale, original.height * scale);
        const ctx = bitmap.getContext('2d'); ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(original, 0, 0, bitmap.width, bitmap.height);
      }
      cells.push(new Cell(bitmap, Math.round(image.x * scale + dx), Math.round(image.y * scale + dy)));
      update.set(cells.length / clip.images.length, 'Reading drawings');
    }
    check();
    const layers = clip.layers.map((l) => ({ ...Doc.newLayer(l.name), opacity: l.opacity, blend: l.blend }));
    const group = Doc.newGroup(clip.name);
    group.open = false;
    for (const l of layers) l.parent = group.id;
    const outer = Doc.ancestors(anchor).pop() || anchor, insert = p.layers.indexOf(outer) + 1;
    Doc.change('Place animation clip', () => {
      p.layers.splice(insert, 0, ...layers, group);
      const put = (frame, refs) => {
        refs.forEach((ref, n) => {
          if (ref != null) frame.cells[layers[n].id] = cells[ref];
        });
        frame.v++;
      };
      let elapsed = 0;
      if (timing === 'insert') {
        const added = [];
        for (const run of runs) {
          while (elapsed < run.end) {
            const frame = Doc.newFrame();
            frame.hold = Math.min(99, run.end - elapsed);
            put(frame, run.refs);
            added.push(frame);
            elapsed += frame.hold;
          }
        }
        p.frames = p.frames.slice(0, start).concat(added, p.frames.slice(start));
      } else {
        let run = 0;
        for (let i = start; run < runs.length; i++) {
          while (run < runs.length && elapsed >= runs[run].end) run++;
          if (run === runs.length) break;
          if (i === p.frames.length) p.frames.push(Doc.newFrame());
          const frame = p.frames[i];
          put(frame, runs[run].refs);
          elapsed += frame.hold;
        }
      }
      Doc.li = p.layers.indexOf(group);
    });
    return group;
  },

  open() {
    if (!Doc.p || !Mega.on()) return;
    Player.stop();
    const p = Doc.p;
    const pane = h('div', { class: 'mtpl-pane' });
    let modal, busy = false, view = 'saved', turn = 0;
    const current = () => modal.el.isConnected && Mega.on() && Doc.p === p;
    const buttons = ['saved', 'capture'].map((key) => h('button', {
      class: 'btn small', 'aria-pressed': String(view === key), onclick: () => { if (!busy) switchTo(key); },
    }, key === 'saved' ? 'Saved clips' : 'Capture a clip'));
    const toolbar = h('div', { class: 'mtpl-tabs', role: 'group', 'aria-label': 'Clip library views' }, buttons);
    const run = async (title, fn) => {
      if (busy || !current()) return;
      busy = true;
      const progress = UI.progress(title);
      try { await fn(progress); }
      catch (e) { if (!progress.cancelled && current()) UI.toast(e.message || String(e), 4200); }
      finally { progress.close(); busy = false; }
    };
    const shelf = async (version) => {
      pane.replaceChildren(h('p', { class: 'mg-note' }, 'Loading clips…'));
      let cards;
      try { cards = (await this.read('cards')).sort((a, b) => b.created - a.created); }
      catch (e) { if (current() && version === turn) pane.replaceChildren(h('p', null, 'Could not open clips. ' + e.message)); return; }
      if (!current() || version !== turn) return;
      pane.replaceChildren(h('p', { class: 'mg-note' }, cards.length
        ? 'Place a clip on new layers at frame ' + (Doc.fi + 1) + '. The drawings follow this scene’s frame timing.'
        : 'Capture a frame range to reuse its drawings in any animation on this device.'));
      for (const card of cards) {
        const place = () => run('Placing clip', async (progress) => {
          const placed = await this.place(card.id, progress);
          if (placed) { modal.close(); UI.toast('Placed ' + card.name); }
        });
        const remove = async () => {
          if (!await UI.confirm('Delete clip?', 'Remove “' + card.name + '” from your saved clips? Placed drawings stay in their animations.', 'Delete', true) || !current()) return;
          await run('Removing clip', async () => { await this.write(card.id); await shelf(++turn); });
        };
        pane.append(h('div', { class: 'mtpl-card' },
          h('img', { alt: '', src: card.preview }),
          h('div', { class: 'mtpl-card-info' }, h('strong', null, card.name),
            h('span', null, card.layers + (card.layers === 1 ? ' layer' : ' layers') + ' · ' +
              card.count + (card.count === 1 ? ' frame' : ' frames') + ' · ' + Number(card.seconds.toFixed(2)) + ' s')),
          h('button', { class: 'btn small', onclick: place, 'aria-label': 'Place ' + card.name }, 'Place'),
          h('button', { class: 'ib', title: 'Delete ' + card.name, 'aria-label': 'Delete ' + card.name, onclick: remove }, icon('trash'))));
      }
    };
    const captureForm = () => {
      const scopes = p.layers.slice().reverse().filter((l) => l.visible && !Doc.ancestors(l).some((g) => g.rig || !g.visible));
      const scope = h('select', { class: 'inp' }, h('option', { value: 'all' }, 'All visible layers'),
        ...scopes.map((l) => h('option', { value: l.id }, Doc.ancestors(l).reverse().map((g) => g.name + ' / ').join('') + l.name)));
      const format = h('select', { class: 'inp' }, h('option', { value: 'layers' }, 'Separate drawing layers'),
        h('option', { value: 'camera' }, 'Camera view on one layer'));
      const name = h('input', { class: 'inp', type: 'text', maxlength: 80, value: p.name + ' clip' });
      const number = (v) => h('input', { type: 'number', class: 'inp', min: 1, max: p.frames.length, step: 1, value: v });
      const first = number(1), last = number(p.frames.length);
      const field = (label, input) => h('label', { class: 'mtpl-field' }, h('span', null, label), input);
      const note = h('p', { class: 'mg-note' });
      const formatChanged = () => {
        scope.disabled = format.value === 'camera';
        note.textContent = scope.disabled ? 'Captures all visible drawings through the camera on a transparent background.'
          : 'Each visible layer stays separate. Rigs and effects become editable drawings on each frame.';
      };
      format.addEventListener('change', formatChanged); formatChanged();
      const form = h('form', { class: 'mtpl-form', onsubmit: (e) => {
        e.preventDefault();
        run('Capturing clip', async (progress) => {
          const card = await this.capture({ name: name.value, scope: scope.value, first: first.valueAsNumber - 1,
            last: last.valueAsNumber - 1, camera: scope.disabled }, progress);
          if (current() && card) { switchTo('saved'); UI.toast('Saved ' + card.name); }
        });
      } }, field('Clip name', name), field('Capture as', format), field('Source', scope),
      h('div', { class: 'mtpl-range' }, field('First frame', first), field('Last frame', last)),
      note, h('button', { class: 'primary', type: 'submit' }, 'Save clip'));
      pane.replaceChildren(form);
    };
    const switchTo = (key) => {
      view = key; turn++;
      buttons.forEach((button, i) => button.setAttribute('aria-pressed', String((i === 0) === (key === 'saved'))));
      if (key === 'saved') shelf(turn); else captureForm();
    };
    modal = UI.modal({ title: 'Animation clips', cls: 'mtpl-modal', body: h('div', null, toolbar, pane) });
    switchTo('saved');
  },
};
