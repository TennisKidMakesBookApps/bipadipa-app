'use strict';
/* Export: video (MP4 / WebM with sound), GIF, PNG frames (zip), sprite sheet, single frame, project file. */
const Exporter = {
  open() {
    const p = Doc.p, o = Prefs.d.export, ex = p.settings.export, n = p.frames.length, mode = Modes.of(p);
    if (Selection.floating) Selection.commit();
    Player.stop();
    // per-animation choices; empty ones come from what the animation is made for
    const st = {
      format: ex.format || (mode ? Modes.exportFormat(p) : o.format),
      scale: ex.scale || (mode && mode.scale) || (mode ? 1 : o.scale) || 1,
      target: Modes.get(ex.target) && !(Modes.get(ex.target).w === p.width && Modes.get(ex.target).h === p.height) ? ex.target : 'project',
      fit: ['blur', 'fit', 'fill'].includes(ex.fit) ? ex.fit : 'blur',
    };
    const remember = () => {
      Object.assign(ex, st); o.format = st.format; Prefs.save();
      Doc.dirty = true; Saver.schedule();
    };
    let from = 1, to = n;
    const opt = h('div', { style: 'display:flex;flex-direction:column;gap:14px' });
    const vmime = this.videoMime(true) || this.videoMime(false);
    const vfmt = vmime.startsWith('video/mp4') ? 'MP4' : 'WebM';
    const draw = () => {
      opt.textContent = '';
      const f = st.format, parts = [];
      if (f !== 'project') parts.push(this.sizeField(st, o, () => { remember(); draw(); }));
      if (f === 'video' || f === 'gif' || f === 'png' || f === 'sprite') {
        const a = h('input', { class: 'inp num', type: 'number', min: 1, max: n, value: from, oninput: (e) => { from = clamp(+e.target.value | 0, 1, n); lengthNote(); } });
        const b = h('input', { class: 'inp num', type: 'number', min: 1, max: n, value: to, oninput: (e) => { to = clamp(+e.target.value | 0, 1, n); lengthNote(); } });
        parts.push(UI.field('Frames', h('div', { class: 'row' }, 'From', a, 'to', b, h('span', { class: 'ob-hint' }, 'of ' + n))));
      }
      const warn = h('p', { class: 'warn hidden' });
      const lengthNote = () => {
        const t = Modes.get(st.target) || mode;
        if (f !== 'video' || !t || !t.maxSec) return;
        const starts = Doc.starts(), a0 = clamp(from - 1, 0, n - 1), b0 = clamp(to - 1, a0, n - 1);
        const sec = ((starts[b0 + 1] - starts[a0]) / p.fps) * clamp(o.loops | 0, 1, 20);
        warn.textContent = `This video will be ${fmtLength(sec)} long. ${t.name} can be up to ${fmtLength(t.maxSec)}, so it may be posted as a normal video instead.`;
        warn.classList.toggle('hidden', sec <= t.maxSec);
      };
      if (f === 'video') {
        parts.push(UI.field('Repeat', h('div', { class: 'row' },
          UI.select({ options: [1, 2, 3, 4, 5, 10].map((v) => [v, v === 1 ? 'Play once' : v + ' times']), value: o.loops, onChange: (v) => { o.loops = +v; Prefs.save(); lengthNote(); } }))));
        parts.push(UI.toggle({ label: 'Include sound', value: o.audio, onChange: (v) => { o.audio = v; Prefs.save(); } }));
        parts.push(h('p', null, `Saves a ${vfmt} video. Keep BipaDipa visible until the recording finishes.`));
        parts.push(warn);
      }
      if (f === 'gif') {
        parts.push(h('div', { class: 'row' },
          UI.toggle({ label: 'Transparent background', value: o.transparent, onChange: (v) => { o.transparent = v; Prefs.save(); draw(); } }),
          UI.toggle({ label: 'Loop forever', value: o.gifLoop, onChange: (v) => { o.gifLoop = v; Prefs.save(); } }),
          UI.toggle({ label: 'Smooth colours (dither)', value: o.dither, onChange: (v) => { o.dither = v; Prefs.save(); } })));
        parts.push(h('p', null, 'GIFs have no sound and at most 256 colours per frame.'));
      }
      if (f === 'png' || f === 'sprite' || f === 'frame') {
        parts.push(UI.toggle({ label: 'Transparent background', value: o.transparent, onChange: (v) => { o.transparent = v; Prefs.save(); draw(); } }));
      }
      if (f === 'sprite') {
        parts.push(UI.field('Columns', h('input', { class: 'inp num', type: 'number', min: 0, max: 100, value: o.cols, title: '0 = automatic', oninput: (e) => { o.cols = clamp(+e.target.value | 0, 0, 100); Prefs.save(); } }),
          h('span', { class: 'note' }, '0 picks a near-square layout. Frames are placed left to right, top to bottom.')));
      }
      if (f === 'png') parts.push(h('p', null, 'Saves every frame as a numbered PNG picture inside one .zip file.'));
      if (f === 'frame') parts.push(h('p', null, `Saves frame ${Doc.fi + 1} as a PNG picture.`));
      if (f === 'project') parts.push(h('p', null, 'Saves the whole project (every layer, frame and sound) as a .bipa file. Use it as a backup, or open it on another computer with "Open project file" on the projects screen.'));
      opt.append(...parts);
      lengthNote();
    };
    const body = h('div', { style: 'display:flex;flex-direction:column;gap:16px' },
      UI.seg({
        options: [['video', 'Video'], ['gif', 'GIF'], ['png', 'PNG frames'], ['sprite', 'Sprite sheet'], ['frame', 'This frame'], ['project', 'Project file']],
        value: st.format, cls: 'flagged', onChange: (v) => { st.format = v; remember(); draw(); },
      }), opt);
    draw();
    UI.modal({
      title: 'Export', cls: 'wide', body,
      buttons: [{ label: 'Cancel' }, { label: 'Export', primary: true, onClick: () => { setTimeout(() => this.run({ ...o, ...st, from, to }), 0); } }],
    });
  },
  /* "Shape and size": this animation's own size (scaled), or the size of another mode, which
     changes the shape automatically (blurred background, plain background or zoom to fill). */
  sizeField(st, o, changed) {
    const p = Doc.p, mode = Modes.of(p);
    const targets = [['project', `This animation's size${mode ? ' (' + mode.name + ')' : ''}`]];
    for (const m of MODES) if (!(m.w === p.width && m.h === p.height)) targets.push([m.id, `${m.name} (${m.w} × ${m.h})`]);
    const box = h('div', { style: 'display:flex;flex-direction:column;gap:10px' });
    const row = h('div', { class: 'row' }, UI.select({ options: targets, value: st.target, onChange: (v) => { st.target = v; changed(); } }));
    box.append(row);
    const t = Modes.get(st.target);
    if (!t) {
      const label = h('span', { class: 'ob-hint' }, Math.round(p.width * st.scale) + ' × ' + Math.round(p.height * st.scale) + ' px');
      row.append(UI.select({ options: [[0.25, '25%'], [0.5, '50%'], [0.75, '75%'], [1, '100%'], [1.5, '150%'], [2, '200%'], [4, '400%']], value: st.scale, onChange: (v) => { st.scale = +v; changed(); } }), label);
      return UI.field('Shape and size', box);
    }
    row.append(h('span', { class: 'ob-hint' }, t.w + ' × ' + t.h + ' px'));
    if (Modes.sameShape(p.width, p.height, t.w, t.h)) {
      box.append(h('span', { class: 'note' }, 'Same shape, so it is just resized.'));
      return UI.field('Shape and size', box);
    }
    const pv = h('canvas', { class: 'fit-pv' + (o.transparent && st.format !== 'video' ? ' checker' : '') });
    const k = Math.min(200 / t.w, 150 / t.h);
    pv.width = Math.round(t.w * k * 2); pv.height = Math.round(t.h * k * 2);
    pv.style.width = Math.round(t.w * k) + 'px'; pv.style.height = Math.round(t.h * k) + 'px';
    const show = () => Render.fitted(Doc.frame, pv, st.fit, o.transparent && st.format !== 'video');
    box.append(h('div', { class: 'row', style: 'align-items:flex-start;gap:16px' },
      h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
        h('span', { class: 'note' }, `${t.name} is ${Modes.shapeWord(t.w, t.h)}, so your animation is fitted in automatically:`),
        UI.seg({ options: [['blur', 'Blurred background'], ['fit', 'Plain background'], ['fill', 'Zoom to fill']], value: st.fit, onChange: (v) => { st.fit = v; changed(); } }),
        h('span', { class: 'note' }, st.fit === 'fill' ? 'Zoom to fill cuts off the edges.' : 'Your whole picture is kept.')),
      pv));
    show();
    return UI.field('Shape and size', box);
  },

  async run(o) {
    if (Tween.working) { UI.toast('Finishing the in-betweens…', 4000); await Tween.working; }
    const p = Doc.p, name = safeName(p.name);
    if (o.format === 'project') {
      if (await Saver.save()) return this.saveProjectFile(p.id);
      return;
    }
    if (o.format === 'frame') {
      const r = this.renderer(o), c = createCanvas(r.W, r.H);
      r.draw(Doc.frame, c);
      downloadBlob(await canvasToBlob(c), `${name}-frame-${Doc.fi + 1}.png`);
      UI.toast('Exported frame ' + (Doc.fi + 1));
      return;
    }
    const titles = { video: 'Recording video', gif: 'Making GIF', png: 'Saving PNG frames', sprite: 'Making sprite sheet' };
    const prog = UI.progress(titles[o.format], o.format === 'video' ? 'Keep BipaDipa visible while the video records.' : '');
    try {
      let blob = null, ext = '';
      if (o.format === 'gif') { blob = await this.gif(o, prog); ext = 'gif'; }
      else if (o.format === 'png') { blob = await this.pngZip(o, prog); ext = 'zip'; }
      else if (o.format === 'sprite') { blob = await this.sprite(o, prog); ext = 'png'; }
      else if (o.format === 'video') { blob = await this.video(o, prog); ext = blob && blob.type.includes('mp4') ? 'mp4' : 'webm'; }
      const cancelled = prog.cancelled;
      prog.close();
      if (!blob || cancelled) { UI.toast('Export cancelled'); return; }
      downloadBlob(blob, `${name}.${ext}`);
      UI.toast(`Exported ${name}.${ext} (${(blob.size / 1048576).toFixed(1)} MB)`, 3500);
    } catch (err) {
      console.error(err);
      prog.close();
      UI.alert('Export failed', err.message || String(err));
    }
  },

  range(o) {
    const n = Doc.p.frames.length;
    const a = clamp((o.from | 0) - 1, 0, n - 1), b = clamp((o.to | 0) - 1, a, n - 1);
    return [a, b];
  },
  /* Output size and a function that draws a frame at that size. */
  renderer(o, even) {
    const p = Doc.p, t = Modes.get(o.target);
    let W, H;
    if (t) { W = t.w; H = t.h; } else { W = Math.max(1, Math.round(p.width * (o.scale || 1))); H = Math.max(1, Math.round(p.height * (o.scale || 1))); }
    if (even) { W += W & 1; H += H & 1; }
    const transparent = !!o.transparent && o.format !== 'video';
    const draw = !t || Modes.sameShape(p.width, p.height, W, H)
      ? (f, c) => Render.frame(f, { canvas: c, transparent })
      : (f, c) => Render.fitted(f, c, o.fit, transparent);
    return { W, H, draw };
  },

  async gif(o, prog) {
    const p = Doc.p, [a, b] = this.range(o), { W, H, draw } = this.renderer(o);
    const c = createCanvas(W, H), x = c.getContext('2d', { willReadFrequently: true });
    const enc = new GIFEncoder(W, H, { loop: o.gifLoop ? 0 : -1, transparent: !!o.transparent, dither: !!o.dither });
    const starts = Doc.starts();
    let prev = 0;
    for (let i = a; i <= b; i++) {
      if (prog.cancelled) return null;
      draw(p.frames[i], c);
      const end = Math.round(((starts[i + 1] - starts[a]) / p.fps) * 100);
      const delay = Math.max(2, end - prev);
      prev += delay;
      enc.addFrame(x.getImageData(0, 0, W, H), delay);
      prog.set((i - a + 1) / (b - a + 1), `Frame ${i - a + 1} of ${b - a + 1}`);
      await sleep(0);
    }
    prog.set(1, 'Finishing…');
    await sleep(0);
    return enc.finish();
  },

  async pngZip(o, prog) {
    const p = Doc.p, [a, b] = this.range(o), { W, H, draw } = this.renderer(o), name = safeName(p.name);
    const zw = new ZipKit.Writer(), c = createCanvas(W, H);
    for (let i = a; i <= b; i++) {
      if (prog.cancelled) return null;
      draw(p.frames[i], c);
      await zw.add(`${name}_${String(i + 1).padStart(4, '0')}.png`, await canvasToBlob(c), { compress: false });
      prog.set((i - a + 1) / (b - a + 1), `Frame ${i - a + 1} of ${b - a + 1}`);
    }
    return zw.finish();
  },

  async sprite(o, prog) {
    const p = Doc.p, [a, b] = this.range(o), count = b - a + 1, r = this.renderer(o);
    let { W, H } = r;
    const cols = o.cols > 0 ? Math.min(o.cols, count) : Math.ceil(Math.sqrt(count)), rows = Math.ceil(count / cols);
    const k = Math.min(1, 16384 / (cols * W), 16384 / (rows * H));
    if (k < 1) { W = Math.floor(W * k); H = Math.floor(H * k); UI.toast('Sprite sheet was too big, so frames were made smaller'); }
    const sheet = createCanvas(cols * W, rows * H), sx = sheet.getContext('2d'), c = createCanvas(W, H);
    for (let i = a; i <= b; i++) {
      if (prog.cancelled) return null;
      r.draw(p.frames[i], c);
      const n = i - a;
      sx.drawImage(c, (n % cols) * W, Math.floor(n / cols) * H);
      prog.set((n + 1) / count);
      if (n % 8 === 7) await sleep(0);
    }
    return canvasToBlob(sheet);
  },

  videoMime(audio) {
    if (!window.MediaRecorder) return '';
    const withAudio = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    const videoOnly = ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    return (audio ? withAudio : videoOnly).find((m) => MediaRecorder.isTypeSupported(m)) || '';
  },
  async waitUntil(t) {
    for (;;) {
      const d = t - performance.now();
      if (d <= 1) return;
      await sleep(Math.min(d, 50));
    }
  },
  async video(o, prog) {
    if (!window.MediaRecorder) throw new Error('This browser cannot record video. Try Chrome or Edge.');
    await this.warmUp(prog);
    let blob = await this.record(o, prog);
    if (blob && !blob.size && !prog.cancelled) { prog.set(0, 'Trying again…'); blob = await this.record(o, prog); }
    if (blob && !blob.size) throw new Error('The video came out empty. Please try again.');
    return blob;
  },
  /* The first recording after the app opens can come out empty while the browser's video encoder
     starts up, so record a tiny throwaway clip first and wait until it produces data. */
  async warmUp(prog) {
    if (this.warm) return;
    const mime = this.videoMime(false);
    const c = createCanvas(64, 64), x = c.getContext('2d');
    const s = c.captureStream(0), vt = s.getVideoTracks()[0];
    const rec = new MediaRecorder(s, mime ? { mimeType: mime } : {});
    let got = false;
    rec.ondataavailable = (e) => { if (e.data.size) got = true; };
    const stopped = new Promise((r) => (rec.onstop = r));
    rec.start(50);
    const t = performance.now();
    for (let i = 0; !got && performance.now() - t < 3000 && !prog.cancelled; i++) {
      x.fillStyle = i % 2 ? '#000' : '#fff'; x.fillRect(0, 0, 64, 64);
      if (vt.requestFrame) vt.requestFrame();
      await sleep(40);
    }
    rec.stop();
    await stopped;
    s.getTracks().forEach((tr) => tr.stop());
    this.warm = got;
  },
  async record(o, prog) {
    const p = Doc.p, [a, b] = this.range(o), { W, H, draw } = this.renderer(o, true);
    const c = createCanvas(W, H);
    const stream = c.captureStream(0), vt = stream.getVideoTracks()[0];
    await AudioEngine.decodeAll();
    const withAudio = o.audio && AudioEngine.hasSound();
    let actx = null, dest = null;
    if (withAudio) {
      actx = new AudioContext();
      dest = actx.createMediaStreamDestination();
      stream.addTrack(dest.stream.getAudioTracks()[0]);
    }
    const mime = this.videoMime(withAudio);
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: clamp(W * H * p.fps * 0.3, 2e6, 4e7) } : {});
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise((r) => (rec.onstop = r));
    const starts = Doc.starts(), span = (starts[b + 1] - starts[a]) / p.fps, loops = clamp(o.loops | 0, 1, 20);
    draw(p.frames[a], c);
    rec.start(250);
    if (vt.requestFrame) vt.requestFrame();
    const t0 = performance.now() + 60;
    if (withAudio) {
      if (actx.state === 'suspended') await actx.resume();
      const when = actx.currentTime + 0.06;
      for (let k = 0; k < loops; k++) AudioEngine.schedule(actx, dest, when + k * span, starts[a] / p.fps, starts[b + 1] / p.fps);
    }
    const total = (b - a + 1) * loops;
    let n = 0;
    outer: for (let k = 0; k < loops; k++) {
      for (let i = a; i <= b; i++) {
        if (prog.cancelled) break outer;
        await this.waitUntil(t0 + (k * span + (starts[i] - starts[a]) / p.fps) * 1000);
        draw(p.frames[i], c);
        if (vt.requestFrame) vt.requestFrame();
        prog.set(++n / total, `Frame ${n} of ${total}`);
      }
    }
    if (!prog.cancelled) {
      await this.waitUntil(t0 + loops * span * 1000);
      if (vt.requestFrame) vt.requestFrame();
    }
    rec.stop();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
    if (actx) actx.close();
    if (prog.cancelled) return null;
    return new Blob(chunks, { type: (mime || 'video/webm').split(';')[0] });
  },

  /* ---------- project files (.bipa = zip with json + PNG cells + sounds) ---------- */
  async saveProjectFile(pid) {
    const prog = UI.progress('Saving project file');
    try {
      const blob = await this.projectBlob(pid, prog);
      if (!blob) return;
      prog.close();
      downloadBlob(blob, safeName((await DB.get('index', pid))?.name || 'Animation') + '.bipa');
      UI.toast('Project file saved');
    } catch (err) {
      prog.close();
      UI.alert('Could not save the project file', err.message);
    }
  },
  /* A project as a .bipa file (Blob), straight from storage. Also used to sync the iPad and the PC (animsync.js). */
  async projectBlob(pid, prog = null) {
    {
      const { meta, cells, audio } = await DB.loadProject(pid);
      const zw = new ZipKit.Writer();
      const m = { ...meta, bg: { ...meta.bg, blob: null, hasImage: !!meta.bg.blob } };
      const pos = {}, snd = {};
      let i = 0;
      const used = new Set();
      for (const f of meta.frames) for (const k in f.cells) used.add(f.cells[k]);
      for (const [id, rec] of cells) {
        if (!used.has(id)) continue;
        pos[id] = { x: rec.x, y: rec.y };
        await zw.add('cells/' + id + '.png', rec.blob || await canvasToBlob(await recToCanvas(rec))); // raw pixels become a PNG in the file
        if (prog && ++i % 20 === 0) prog.set(i / cells.size);
        if (prog && prog.cancelled) return null;
      }
      for (const [id, rec] of audio) {
        snd[id] = { name: rec.name, mime: rec.mime };
        await zw.add('audio/' + id, rec.bytes, { compress: true });
      }
      if (meta.bg.blob) await zw.add('background', meta.bg.blob);
      const thumb = await DB.getThumb(pid).catch(() => null);
      if (thumb) await zw.add('thumb.png', thumb);
      await zw.add('project.json', JSON.stringify({ format: 'bipadipa-project', version: 1, meta: m, cells: pos, audio: snd }), { compress: true });
      return zw.finish();
    }
  },
  /* A project file, or a backup of all of them (backupAll): a backup puts back every animation this device doesn't have
     (by id; ones it has are left alone) and returns null. */
  async openProjectFile(file) {
    const zr = await ZipKit.Reader.open(file);
    if (zr.has('bipadipa-backup.json')) return this.restoreBackup(zr);
    return this.readProjectFile(file);
  },
  /* Every animation and character on this device in one file (Luke, 2026-12-23, after losing 8 hours: a copy outside the
     app and outside GitHub). On the iPad it goes to the share sheet (Save to Files); Open project reads it back. */
  BACKED_UP: 'bipadipa-last-backup',
  async backupAll() {
    const list = await DB.listIndex();
    if (!list.length) { UI.toast('There is nothing to back up yet'); return; }
    if (Doc.p) await Saver.save();
    const prog = UI.progress('Backing up your animations');
    try {
      const zw = new ZipKit.Writer(), names = new Set();
      let i = 0;
      for (const it of list) {
        if (prog.cancelled) { prog.close(); return; }
        prog.set(i / list.length, `${++i} of ${list.length}: ${it.name}`);
        const blob = await this.projectBlob(it.id);
        if (!blob) continue;
        let n = safeName(it.name) + (it.character ? ' (character)' : '');
        while (names.has(n)) n += ' 2';
        names.add(n);
        await zw.add('animations/' + n + '.bipa', blob);
      }
      await zw.add('bipadipa-backup.json', JSON.stringify({ format: 'bipadipa-backup', version: 1, made: new Date().toISOString(), app: APP_VERSION, count: names.size }));
      const out = await zw.finish();
      prog.close();
      try { localStorage.setItem(this.BACKED_UP, String(Date.now())); } catch (_) {}
      const d = new Date(), two = (v) => String(v).padStart(2, '0');
      downloadBlob(out, `BipaDipa backup ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}.zip`);
      if (!Doc.p && !$('#gallery').classList.contains('hidden')) Gallery.show();
    } catch (e) { prog.close(); console.error(e); UI.alert('The backup could not be made', e.message); }
  },
  async restoreBackup(zr) {
    const have = new Set((await DB.listIndex()).map((it) => it.id));
    let added = 0, there = 0, bad = 0;
    for (const name of zr.list()) {
      if (!/\.bipa$/i.test(name)) continue;
      try {
        const blob = await zr.read(name, 'blob');
        const inner = await ZipKit.Reader.open(blob);
        const id = JSON.parse(await inner.read('project.json', 'text')).meta.id || null;
        if (id && have.has(id)) { there++; continue; }
        await this.readProjectFile(blob, id);
        added++;
      } catch (e) { console.warn('A file in the backup could not be read', name, e); bad++; }
    }
    UI.toast(`From the backup: ${added} put back${there ? ', ' + there + ' already here' : ''}${bad ? ', ' + bad + ' could not be read' : ''}.`, 5000);
    if (!Doc.p) Gallery.show();
    return null;
  },
  /* keepId: put it in as that project (replacing it), keeping when it was last changed: a synced copy (animsync.js). */
  async readProjectFile(file, keepId = null) {
    const zr = await ZipKit.Reader.open(file);
    if (!zr.has('project.json')) throw new Error('This is not a BipaDipa project file');
    const data = JSON.parse(await zr.read('project.json', 'text'));
    if (data.format !== 'bipadipa-project') throw new Error('This is not a BipaDipa project file');
    const nid = keepId || uid(), meta = data.meta, now = Date.now();
    meta.id = nid;
    if (!keepId || !meta.modified) meta.modified = now;
    meta.bg.blob = meta.bg.hasImage && zr.has('background') ? await zr.read('background', 'blob') : null;
    delete meta.bg.hasImage;
    const cells = [];
    for (const id in data.cells) {
      const path = 'cells/' + id + '.png';
      if (!zr.has(path)) continue;
      const blob = new Blob([await zr.read(path, 'arraybuffer')], { type: 'image/png' });
      cells.push([id, { x: data.cells[id].x, y: data.cells[id].y, blob }]);
    }
    const audio = [];
    for (const id in data.audio) if (zr.has('audio/' + id)) audio.push([id, { ...data.audio[id], bytes: await zr.read('audio/' + id, 'arraybuffer') }]);
    const index = { id: nid, name: meta.name, width: meta.width, height: meta.height, fps: meta.fps, mode: meta.mode || null, frames: meta.frames.length, created: meta.created || now, modified: meta.modified, character: !!meta.character };
    const thumb = zr.has('thumb.png') ? new Blob([await zr.read('thumb.png', 'arraybuffer')], { type: 'image/png' }) : null;
    if (keepId) await DB.deleteProject(keepId); // the old drawings of it go
    await DB.saveProject(nid, { index, meta, cells, audio, thumb });
    return nid;
  },
};
