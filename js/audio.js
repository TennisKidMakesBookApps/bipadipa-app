'use strict';
/* Sound: decoding, playback in sync with the animation, voice recording, sound-effect library.
   A track holds clips: { id, asset, name, start (s), offset (s into the sound), dur (s), vol }. */
const AudioEngine = {
  ctx: null, buffers: new Map(), peaks: new Map(), sources: [],

  ensure() {
    // iPad Safari: play sound like a video app does (not muted along with system alert sounds).
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (_) {}
    if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  },
  reset() { this.stop(); this.buffers.clear(); this.peaks.clear(); },
  hasSound() { return Doc.p.audio.tracks.some((t) => !t.muted && t.clips.length); },
  async decode(id) {
    if (this.buffers.has(id)) return this.buffers.get(id);
    const a = Doc.p.audio.assets[id];
    if (!a) return null;
    try {
      const buf = await this.ensure().decodeAudioData(a.bytes.slice(0));
      this.buffers.set(id, buf);
      return buf;
    } catch (e) { console.warn('Sound could not be decoded', e); return null; }
  },
  async decodeAll() {
    const used = new Set();
    for (const t of Doc.p.audio.tracks) for (const c of t.clips) used.add(c.asset);
    await Promise.all([...used].map((id) => this.decode(id)));
  },

  /* Schedule every clip that overlaps [from, to) seconds of the animation, starting at audio time `when`. */
  schedule(ctx, dest, when, from, to = Infinity) {
    const out = [];
    for (const t of Doc.p.audio.tracks) {
      if (t.muted) continue;
      for (const c of t.clips) {
        const buf = this.buffers.get(c.asset);
        if (!buf) continue;
        const cs = c.start, ce = Math.min(c.start + c.dur, to);
        if (ce <= from || cs >= to) continue;
        const skip = Math.max(0, from - cs);
        const src = ctx.createBufferSource(), g = ctx.createGain();
        src.buffer = buf;
        g.gain.value = (c.vol == null ? 1 : c.vol) * (t.vol == null ? 1 : t.vol);
        src.connect(g).connect(dest);
        const dur = ce - cs - skip;
        if (dur <= 0) continue;
        src.start(when + Math.max(0, cs - from), c.offset + skip, dur);
        out.push(src);
      }
    }
    return out;
  },
  play(fromSec) {
    this.stop();
    if (!Doc.p || !this.hasSound()) return;
    const ctx = this.ensure();
    this.sources = this.schedule(ctx, ctx.destination, ctx.currentTime + 0.02, fromSec);
  },
  stop() {
    for (const s of this.sources) { try { s.stop(); } catch (_) {} }
    this.sources = [];
  },
  preview(assetId) {
    const buf = this.buffers.get(assetId);
    if (!buf) return;
    this.stop();
    const ctx = this.ensure(), src = ctx.createBufferSource();
    src.buffer = buf; src.connect(ctx.destination); src.start();
    this.sources = [src];
  },

  /* Peak amplitude per 1/100 s, for drawing waveforms. */
  peaksFor(id) {
    if (this.peaks.has(id)) return this.peaks.get(id);
    const buf = this.buffers.get(id);
    if (!buf) return null;
    const rate = 100, n = Math.ceil(buf.duration * rate), out = new Float32Array(n);
    const chans = [];
    for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) chans.push(buf.getChannelData(c));
    const per = buf.sampleRate / rate;
    for (let i = 0; i < n; i++) {
      let m = 0;
      const s = Math.floor(i * per), e = Math.min(chans[0].length, Math.floor((i + 1) * per));
      for (const ch of chans) for (let j = s; j < e; j += 3) { const v = Math.abs(ch[j]); if (v > m) m = v; }
      out[i] = m;
    }
    const res = { rate, data: out };
    this.peaks.set(id, res);
    return res;
  },

  /* Add a sound at a time (seconds) – goes into the first track with room, or a new track. */
  async addSound(name, bytes, mime, at = Doc.timeOf(Doc.fi)) {
    let buf;
    try { buf = await this.ensure().decodeAudioData(bytes.slice(0)); }
    catch (e) { UI.toast("That sound file can't be played. Try MP3, WAV, OGG or M4A."); return null; }
    const id = uid();
    Doc.p.audio.assets[id] = { name, mime: mime || 'audio/wav', bytes };
    this.buffers.set(id, buf);
    const clip = { id: uid(), asset: id, name, start: Math.max(0, at), offset: 0, dur: buf.duration, vol: 1 };
    Doc.change('Add sound', () => {
      const tracks = Doc.p.audio.tracks;
      let t = tracks.find((tr) => !tr.clips.some((c) => c.start < clip.start + clip.dur && clip.start < c.start + c.dur));
      if (!t) { t = { id: uid(), name: 'Track ' + (tracks.length + 1), vol: 1, muted: false, clips: [] }; tracks.push(t); }
      t.clips.push(clip);
    });
    Timeline.setAudioVisible(true);
    UI.toast(`Added "${name}"`);
    return clip;
  },
};

/* ---------- voice recording ---------- */
const Recorder = {
  async open() {
    if (!navigator.mediaDevices || !window.MediaRecorder) { UI.toast('This browser cannot record sound'); return; }
    let stream = null, rec = null, chunks = [], t0 = 0, timer = 0, startAt = 0;
    const time = h('div', { class: 'rec-time' }, '0:00.0');
    const btn = h('button', { class: 'rec-big', title: 'Start recording' }, icon('mic'));
    const note = h('p', null, 'The animation plays once from the current frame while you record, so you can talk in time with it. Recording keeps going until you press stop.');
    let playAlong = true;
    const stopAll = () => {
      clearInterval(timer);
      if (Player.playing) Player.stop();
      if (stream) stream.getTracks().forEach((t) => t.stop());
    };
    const m = UI.modal({
      title: 'Record voice',
      body: h('div', { style: 'display:flex;flex-direction:column;gap:12px' }, note, btn, time,
        UI.toggle({ label: 'Play the animation while recording', value: true, onChange: (v) => (playAlong = v) })),
      buttons: [{ label: 'Close' }],
      onClose: () => { if (rec && rec.state === 'recording') { rec.onstop = null; rec.stop(); } stopAll(); },
    });
    const finish = async () => {
      stopAll();
      const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
      m.close();
      const n = Object.values(Doc.p.audio.assets).filter((a) => a.name.startsWith('Voice')).length + 1;
      await AudioEngine.addSound('Voice ' + n, await blob.arrayBuffer(), blob.type, startAt);
    };
    btn.addEventListener('click', async () => {
      if (rec && rec.state === 'recording') { rec.stop(); return; }
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
      catch (e) { UI.toast('Microphone access was blocked. Allow it in the browser address bar and try again.', 5000); return; }
      chunks = [];
      rec = new MediaRecorder(stream);
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => DesktopUpdates.track(finish());
      rec.start();
      t0 = performance.now();
      btn.classList.add('live'); btn.innerHTML = ''; btn.append(icon('stop')); btn.title = 'Stop recording';
      timer = setInterval(() => (time.textContent = fmtTime((performance.now() - t0) / 1000)), 100);
      if (playAlong) Player.play({ loop: false, mute: true });
      startAt = Timeline.playheadUnit / Doc.p.fps; // Playback may have restarted at the beginning.
    });
  },
};

/* ---------- built-in sound effects ---------- */
const SfxBrowser = {
  open() {
    if (typeof SFX === 'undefined') { UI.toast('Sound effects are not available'); return; }
    const cats = [...new Set(SFX.list.map((s) => s.category))];
    const list = h('div', { class: 'sfx-list' });
    const cache = new Map();
    const get = async (id) => { if (!cache.has(id)) cache.set(id, await SFX.render(id)); return cache.get(id); };
    const draw = (cat) => {
      list.textContent = '';
      for (const s of SFX.list.filter((x) => !cat || x.category === cat)) {
        list.append(h('div', { class: 'sfx-row' },
          h('b', null, s.name, h('small', null, s.category)),
          h('button', { class: 'ib', title: 'Listen', onclick: async () => {
            const buf = await get(s.id), ctx = AudioEngine.ensure(), src = ctx.createBufferSource();
            src.buffer = buf; src.connect(ctx.destination); src.start();
          } }, icon('play')),
          h('button', { class: 'ib', title: 'Add at the current frame', onclick: async () => {
            const buf = await get(s.id);
            m.close();
            await AudioEngine.addSound(s.name, encodeWAV(buf), 'audio/wav');
          } }, icon('plus')),
        ));
      }
    };
    const m = UI.modal({
      title: 'Sound effects', cls: 'wide',
      body: h('div', { style: 'display:flex;flex-direction:column;gap:12px' },
        h('p', null, 'Listen, then add a sound at the current frame. Drag it on the timeline to line it up.'),
        UI.seg({ options: [['', 'All'], ...cats.map((c) => [c, c])], value: '', onChange: draw }), list),
      buttons: [{ label: 'Close' }],
    });
    draw('');
  },
};
