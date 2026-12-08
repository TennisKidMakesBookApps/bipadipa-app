'use strict';
/* Import pictures, video, GIFs, picture sequences and sounds. */
const Importer = {
  menu(anchor) {
    UI.menu(anchor, [
      { label: 'Picture onto this layer…', icon: 'image', onClick: () => this.pickImage() },
      { label: 'Picture as background…', icon: 'image', onClick: () => this.pickBackground() },
      '-',
      { label: 'Video to frames (rotoscope)…', icon: 'film', onClick: () => this.pickVideo() },
      { label: 'Animated GIF to frames…', icon: 'frames', onClick: () => this.pickGif() },
      { label: 'Picture sequence to frames…', icon: 'frames', onClick: () => this.pickSequence() },
      '-',
      { label: 'Sound file…', icon: 'music', onClick: () => this.pickAudio() },
    ]);
  },

  async pickImage() { const [f] = await pickFiles('image/*'); if (f) await this.imageFile(f); },
  async imageFile(file) {
    let c;
    try { c = await blobToCanvas(file); } catch (e) { UI.toast("That picture can't be opened"); return; }
    const p = Doc.p, k = Math.min(1, p.width / c.width, p.height / c.height);
    if (Tools.id !== 'select') Tools.set('select');
    const cx = k === 1 ? Math.round((p.width - c.width) / 2) + c.width / 2 : p.width / 2;
    const cy = k === 1 ? Math.round((p.height - c.height) / 2) + c.height / 2 : p.height / 2;
    if (Selection.place(c, cx, cy, { sx: k, sy: k, label: 'Import picture' })) UI.toast('Drag to place it, use the corners to resize, then press Enter');
  },
  async pickBackground() {
    const [f] = await pickFiles('image/*');
    if (!f) return;
    try { await Editor.setBackgroundImage(f); } catch (e) { UI.toast("That picture can't be opened"); }
  },
  async pickAudio() {
    const [f] = await pickFiles('audio/*,video/mp4,video/webm,.mp3,.wav,.ogg,.m4a,.aac,.flac');
    if (!f) return;
    await AudioEngine.addSound(f.name.replace(/\.[^.]+$/, ''), await f.arrayBuffer(), f.type);
  },

  /* Put a list of {cell, hold?} into the animation. mode 'layer': new layer starting at the current frame
     (adds frames when needed). mode 'frames': new frames after the current one, on the current layer. */
  placeFrames(items, name, mode) {
    Doc.change('Import ' + name, () => {
      const p = Doc.p;
      if (mode === 'frames') {
        const layer = Doc.layer, at = Doc.fi + 1;
        const frames = items.map((it) => { const f = Doc.newFrame(); f.cells[layer.id] = it.cell; if (it.hold) f.hold = it.hold; return f; });
        p.frames.splice(at, 0, ...frames);
        Doc.fi = at;
      } else {
        const layer = Doc.newLayer(name);
        p.layers.splice(Doc.li + 1, 0, layer);
        Doc.li = Doc.li + 1;
        const start = Doc.fi;
        items.forEach((it, k) => {
          let f = p.frames[start + k];
          if (!f) { f = Doc.newFrame(); if (it.hold) f.hold = it.hold; p.frames.push(f); }
          f.cells[layer.id] = it.cell;
          f.v++;
        });
      }
    });
    UI.toast(`Imported ${items.length} frame${items.length === 1 ? '' : 's'}`);
  },
  fitCanvas(src, sw, sh, fit) {
    const p = Doc.p, c = createCanvas(p.width, p.height), x = c.getContext('2d');
    const r = fitRect(sw, sh, p.width, p.height, fit);
    x.imageSmoothingQuality = 'high';
    x.drawImage(src, r.x, r.y, r.w, r.h);
    return c;
  },
  modeField(state) {
    return UI.field('Put the frames', UI.seg({ options: [['layer', 'On a new layer from this frame'], ['frames', 'As new frames after this one']], value: state.mode, onChange: (v) => (state.mode = v) }));
  },
  fitField(state) {
    return UI.field('Fit', UI.seg({ options: [['contain', 'Fit inside'], ['cover', 'Fill and crop'], ['stretch', 'Stretch']], value: state.fit, onChange: (v) => (state.fit = v) }));
  },

  /* ---------- video ---------- */
  async pickVideo() {
    const [file] = await pickFiles('video/*');
    if (file) await this.videoFile(file);
  },
  async videoFile(file) {
    const url = URL.createObjectURL(file);
    const v = h('video', { muted: true, playsinline: true, preload: 'auto', src: url });
    v.muted = true;
    try { await once(v, 'loadeddata'); } catch (e) { URL.revokeObjectURL(url); UI.toast("That video can't be opened in this browser. Try an MP4 or WebM."); return; }
    if (!isFinite(v.duration)) {
      // some recorded videos don't store their length: seek far ahead so the browser works it out
      v.currentTime = 1e7;
      await Promise.race([once(v, 'durationchange'), sleep(4000)]);
      v.currentTime = 0;
      await Promise.race([once(v, 'seeked'), sleep(2000)]);
    }
    const p = Doc.p, dur = isFinite(v.duration) ? v.duration : 0;
    const st = { mode: 'layer', fit: 'contain', fps: p.fps, from: 0, to: Math.min(dur, 30), sound: true };
    const count = h('span', { class: 'note' });
    const upd = () => (count.textContent = `${Math.max(0, Math.round((st.to - st.from) * st.fps))} frames will be made (video is ${dur.toFixed(1)} s long).`);
    const num = (key, max) => h('input', { class: 'inp num', type: 'number', step: 0.1, min: 0, max, value: st[key].toFixed(1), oninput: (e) => { st[key] = clamp(+e.target.value || 0, 0, max); upd(); } });
    upd();
    UI.modal({
      title: 'Import video', cls: 'wide',
      body: h('div', { style: 'display:flex;flex-direction:column;gap:14px' },
        h('p', null, 'Turns the video into drawings you can trace over. Tip: lower the new layer\'s opacity and draw on a layer above it.'),
        UI.field('Part of the video (seconds)', h('div', { class: 'row' }, 'From', num('from', dur), 'to', num('to', dur))),
        UI.field('Frames per second taken from the video', UI.seg({ options: [[6, '6'], [8, '8'], [12, '12'], [15, '15'], [24, '24'], [30, '30']].concat([[p.fps, p.fps + ' (project)']].filter(([x]) => ![6, 8, 12, 15, 24, 30].includes(x))), value: st.fps, onChange: (x) => { st.fps = +x; upd(); } }), count),
        this.modeField(st), this.fitField(st),
        UI.toggle({ label: "Also import the video's sound", value: st.sound, onChange: (x) => (st.sound = x) })),
      buttons: [{ label: 'Cancel', onClick: () => URL.revokeObjectURL(url) }, { label: 'Import', primary: true, onClick: () => { this.extractVideo(file, v, url, st); } }],
    });
  },
  async extractVideo(file, v, url, st) {
    const n = Math.round((st.to - st.from) * st.fps);
    if (n < 1) { UI.toast('Choose a longer part of the video'); URL.revokeObjectURL(url); return; }
    if (n > 600 && !(await UI.confirm('Lots of frames', `This makes ${n} frames, which uses a lot of memory. Continue?`, 'Continue'))) { URL.revokeObjectURL(url); return; }
    const prog = UI.progress('Importing video');
    const items = [];
    try {
      for (let i = 0; i < n; i++) {
        if (prog.cancelled) break;
        v.currentTime = Math.min(st.from + i / st.fps + 0.0001, Math.max(0, v.duration - 0.001));
        await once(v, 'seeked');
        items.push({ cell: Doc.cellFromCanvas(this.fitCanvas(v, v.videoWidth, v.videoHeight, st.fit)) });
        prog.set((i + 1) / n, `Frame ${i + 1} of ${n}`);
      }
    } catch (e) { console.error(e); }
    const cancelled = prog.cancelled;
    prog.close();
    URL.revokeObjectURL(url);
    if (cancelled || !items.length) { UI.toast('Import cancelled'); return; }
    // keep the project's own timing: hold frames if the video was sampled slower than the project fps
    const hold = Math.max(1, Math.round(Doc.p.fps / st.fps));
    if (hold > 1) items.forEach((it) => (it.hold = hold));
    this.placeFrames(items, 'Video', st.mode);
    if (st.sound) {
      try {
        const bytes = await file.arrayBuffer();
        const ctx = AudioEngine.ensure();
        const buf = await ctx.decodeAudioData(bytes.slice(0));
        if (buf && buf.duration > 0) {
          const id = uid();
          Doc.p.audio.assets[id] = { name: file.name, mime: file.type, bytes };
          AudioEngine.buffers.set(id, buf);
          const startAt = Doc.timeOf(st.mode === 'frames' ? Doc.fi : Doc.fi);
          Doc.change('Import video sound', () => {
            const t = { id: uid(), name: 'Video sound', vol: 1, muted: false, clips: [{ id: uid(), asset: id, name: file.name, start: startAt, offset: st.from, dur: Math.min(buf.duration - st.from, st.to - st.from), vol: 1 }] };
            Doc.p.audio.tracks.push(t);
          });
          Timeline.setAudioVisible(true);
        }
      } catch (e) { /* video has no sound we can read */ }
    }
  },

  /* ---------- GIF ---------- */
  async pickGif() {
    const [file] = await pickFiles('image/gif,image/webp,image/png');
    if (!file) return;
    if (!('ImageDecoder' in window)) { UI.toast('This browser cannot read GIF frames, so it was added as one picture'); return this.imageFile(file); }
    const st = { mode: 'layer', fit: 'contain', timing: true };
    UI.modal({
      title: 'Import animated GIF',
      body: h('div', { style: 'display:flex;flex-direction:column;gap:14px' }, this.modeField(st), this.fitField(st),
        UI.toggle({ label: "Keep the GIF's timing (holds frames)", value: true, onChange: (v) => (st.timing = v) })),
      buttons: [{ label: 'Cancel' }, { label: 'Import', primary: true, onClick: () => { this.extractGif(file, st); } }],
    });
  },
  async extractGif(file, st) {
    const prog = UI.progress('Importing GIF');
    try {
      const dec = new ImageDecoder({ data: await file.arrayBuffer(), type: file.type || 'image/gif' });
      await dec.tracks.ready;
      const n = dec.tracks.selectedTrack.frameCount, fps = Doc.p.fps, items = [];
      for (let i = 0; i < n; i++) {
        if (prog.cancelled) break;
        const { image } = await dec.decode({ frameIndex: i });
        const c = this.fitCanvas(image, image.displayWidth, image.displayHeight, st.fit);
        const ms = (image.duration || 0) / 1000;
        image.close();
        items.push({ cell: Doc.cellFromCanvas(c), hold: st.timing && ms ? clamp(Math.round((ms / 1000) * fps), 1, 99) : 0 });
        prog.set((i + 1) / n, `Frame ${i + 1} of ${n}`);
      }
      const cancelled = prog.cancelled;
      prog.close();
      if (cancelled || !items.length) return;
      this.placeFrames(items, 'GIF', st.mode);
    } catch (e) {
      prog.close();
      UI.alert('Could not read that GIF', e.message);
    }
  },

  /* ---------- picture sequence ---------- */
  async pickSequence() {
    const files = (await pickFiles('image/*', true)).sort((a, b) => naturalSort(a.name, b.name));
    if (!files.length) return;
    const st = { mode: 'layer', fit: 'contain' };
    UI.modal({
      title: `Import ${files.length} pictures as frames`,
      body: h('div', { style: 'display:flex;flex-direction:column;gap:14px' }, h('p', null, 'Pictures are used in name order (frame1, frame2, frame10…).'), this.modeField(st), this.fitField(st)),
      buttons: [{ label: 'Cancel' }, { label: 'Import', primary: true, onClick: async () => {
        const prog = UI.progress('Importing pictures');
        const items = [];
        for (let i = 0; i < files.length; i++) {
          if (prog.cancelled) break;
          try {
            const c = await blobToCanvas(files[i]);
            items.push({ cell: Doc.cellFromCanvas(this.fitCanvas(c, c.width, c.height, st.fit)) });
          } catch (e) { console.warn('Skipped', files[i].name); }
          prog.set((i + 1) / files.length);
        }
        const cancelled = prog.cancelled;
        prog.close();
        if (!cancelled && items.length) this.placeFrames(items, 'Pictures', st.mode);
      } }],
    });
  },
};
