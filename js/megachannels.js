'use strict';

/* Numeric editing and a frame/value graph for the same transform tracks used by the stage and exporter. */
const MegaChannels = {
  channels: {
    x: { label: 'Horizontal position', unit: 'px' },
    y: { label: 'Vertical position', unit: 'px' },
    r: { label: 'Rotation', unit: '°' },
    s: { label: 'Scale', unit: '%', factor: 100, min: 2, max: 5000 },
    z: { label: 'Zoom', unit: '%', factor: 100, min: 5, max: 4000 },
    b: { label: 'Bend', unit: '°', min: -360, max: 360 },
  },

  open(initialTrack) {
    if (!Mega.on() || !Doc.p || document.querySelector('.mc-dialog')) return;
    Player.stop();
    const project = Doc.p;
    const targets = project.layers.filter(l => !l.rig && !Doc.riggedGroupOf(l)).reverse();
    const names = l => [...Doc.ancestors(l)].reverse().concat(l).map(row => row.name).join(' / ');
    const target = h('select', { class: 'inp' }, h('option', { value: 'camera' }, 'Camera'),
      targets.map(l => h('option', { value: l.id }, names(l))));
    const current = Mega.target();
    target.value = initialTrack === 'camera' || (!initialTrack && Tools.id === 'camera') || !targets.includes(current) ? 'camera' : current.id;
    const channel = h('select', { class: 'inp' });
    const number = (label, min) => h('input', { type: 'number', class: 'inp', 'aria-label': label, min, step: 1, required: true });
    const frame = number('Selected frame', 1), value = number('Channel value'), to = number('Destination frame', 1);
    value.step = 'any';
    const status = h('p', { class: 'mc-status', 'aria-live': 'polite' });
    const unit = h('span', { class: 'mc-unit' });
    const canvas = h('canvas', { class: 'mc-plot', role: 'slider', tabindex: 0, 'aria-label': 'Scrub frames on the channel graph', 'aria-valuemin': 1 });
    const action = (label, fn, cls = '') => h('button', { class: 'btn ' + cls, onclick: fn }, label);
    const field = (label, element) => h('label', { class: 'mc-field' }, h('span', null, label), element);
    const go = i => {
      if (!Number.isInteger(i) || i < 0 || i >= project.frames.length) return;
      Doc.go(i);
      refresh();
    };
    const prev = action('Previous key', () => go(keys.filter(q => q.i < Doc.fi).pop()?.i));
    const next = action('Next key', () => go(keys.find(q => q.i > Doc.fi)?.i));
    const save = action('Add key', saveKey, 'mc-apply');
    const remove = action('Delete key', deleteKey, 'danger');
    const move = action('Move key', moveKey);
    const inherit = h('option', { value: 'inherit' }, 'Use key timing');
    const setEase = h('select', { class: 'inp', 'aria-label': 'Interpolation to next key' }, inherit,
      Ease.NAMES.map(([id, label]) => h('option', { value: id }, label)),
      h('option', { value: 'custom', disabled: true }, 'Custom curve'));
    const body = h('div', { class: 'mc-channels-body' },
      h('div', { class: 'mc-pair' }, field('Track', target), field('Channel', channel)),
      canvas,
      h('div', { class: 'mc-nav' }, prev, field('Frame', frame), next),
      h('div', { class: 'mc-data' },
        field('Value', h('span', { class: 'mc-input-wrap' }, value, unit)),
        field('Channel timing', setEase), save),
      h('div', { class: 'mc-retime' }, field('Move key to frame', to), move, remove),
      status);
    const chartPadding = { left: 56, right: 16, top: 15, bottom: 25 };
    let keys = [], graph = null, readOnly = false, trackStatus = '';
    const observer = new ResizeObserver(() => draw());
    const dialog = UI.modal({ title: 'Function editor', cls: 'mc-dialog', body,
      buttons: [{ label: 'Done', primary: true }], onClose: () => observer.disconnect() });

    function context() {
      if (target.value === 'camera') return { kind: 'camera', track: Mega.camData(), base: Mega.CAM0() };
      const owner = project.layers.find(l => l.id === target.value);
      return { kind: 'peg', owner, track: owner.peg, base: Mega.PEG0 };
    }
    function updateChannels() {
      const ct = context(), old = channel.value;
      const ids = ct.kind === 'camera' ? ['x', 'y', 'z', 'r'] : ct.owner.kind === 'group' ? ['x', 'y', 's', 'r'] : ['x', 'y', 's', 'r', 'b'];
      channel.replaceChildren(...ids.map(id => h('option', { value: id }, MegaChannels.channels[id].label)));
      channel.value = ids.includes(old) ? old : 'x';
      refresh();
    }
    function refresh() {
      if (!Mega.on() || Doc.p !== project) { dialog.close(); return; }
      const ct = context(), spec = MegaChannels.channels[channel.value], key = Mega.keyAt(ct.track, Doc.fi);
      keys = Mega.keyList(ct.track);
      const pose = key || Mega.valueAt(ct.track, Doc.fi, ct.base);
      const n = (pose[channel.value] ?? ct.base[channel.value]) * (spec.factor || 1);
      readOnly = !!(ct.owner && (ct.owner.locked || Doc.ancestors(ct.owner).some(g => g.locked)));
      frame.max = to.max = String(project.frames.length);
      frame.value = String(Doc.fi + 1);
      value.value = String(Number(n.toFixed(5)));
      value.min = spec.min ?? ''; value.max = spec.max ?? '';
      unit.textContent = spec.unit;
      save.textContent = key ? 'Update key' : 'Add key';
      value.disabled = save.disabled = readOnly;
      remove.disabled = to.disabled = !key || readOnly;
      prev.disabled = !keys.some(q => q.i < Doc.fi);
      next.disabled = !keys.some(q => q.i > Doc.fi);
      setEase.disabled = !key || readOnly || !keys.some(q => q.i > Doc.fi);
      const from = key || keys.filter(q => q.i < Doc.fi).pop()?.k;
      const override = from?.channelEase?.[channel.value];
      inherit.textContent = 'Use key timing (' + Ease.label(from?.e || 'smooth') + ')';
      setEase.value = Array.isArray(override) ? 'custom' : override || 'inherit';
      const here = key ? 'Keyframe' : keys.length ? 'In-between' : 'No keys';
      trackStatus = readOnly ? 'This track is locked.' : here + ' · ' + keys.length + (keys.length === 1 ? ' key' : ' keys') + ' on this track. Moving or deleting a key affects all its channels.';
      canvas.setAttribute('aria-valuemax', frame.max);
      canvas.setAttribute('aria-valuenow', frame.value);
      canvas.setAttribute('aria-valuetext', 'Frame ' + frame.value + ', ' + value.value + spec.unit + ', ' + here);
      to.value = '';
      validateMove();
      if (!graph || graph.track !== ct.track || graph.id !== channel.value || graph.target !== target.value || graph.count !== project.frames.length) {
        graph = { track: ct.track, target: target.value, id: channel.value, count: project.frames.length,
          points: MegaChannels.points(keys, channel.value, ct.base[channel.value], project.frames.length, spec.factor || 1) };
      }
      draw();
    }
    function validateMove() {
      const n = to.valueAsNumber;
      const occupied = Number.isInteger(n) && !!Mega.keyAt(context().track, n - 1);
      to.setCustomValidity(occupied ? 'Choose a frame without a key on this track.' : '');
      move.disabled = to.disabled || !to.validity.valid;
      status.textContent = occupied ? 'Frame ' + n + ' already has a key. Choose an empty frame to move this key.' : trackStatus;
    }
    function saveKey() {
      if (readOnly || !value.reportValidity()) return;
      const ct = context(), spec = MegaChannels.channels[channel.value], fi = Doc.fi;
      const key = Mega.keyAt(ct.track, fi), val = value.valueAsNumber / (spec.factor || 1);
      if (key && Math.abs((key[channel.value] ?? ct.base[channel.value]) - val) < 0.000005 / (spec.factor || 1)) return;
      const pose = { ...ct.base, ...(key || Mega.valueAt(ct.track, fi, ct.base)), [channel.value]: val };
      if (ct.kind === 'camera') Mega.setCamKey(fi, pose);
      else Mega.setPegKey(ct.owner, fi, pose, spec.label + ' key');
      refresh();
    }
    function deleteKey() {
      const ct = context(), id = Mega.idOf(Doc.fi);
      if (readOnly || !ct.track?.keys[id]) return;
      Mega.editTrack(ct, 'Delete transform key', tr => { delete tr.keys[id]; });
      refresh();
    }
    function moveKey() {
      const ct = context(), dest = to.valueAsNumber - 1, from = Mega.idOf(Doc.fi), end = Mega.idOf(dest);
      if (readOnly || !end || !ct.track?.keys[from] || ct.track.keys[end]) return;
      Mega.editTrack(ct, 'Move transform key', tr => {
        tr.keys[end] = tr.keys[from];
        delete tr.keys[from];
      });
      go(dest);
    }
    function draw() {
      if (!graph || !canvas.isConnected) return;
      const box = canvas.getBoundingClientRect(), w = box.width, hh = box.height;
      if (!w || !hh) return;
      const ratio = Math.min(devicePixelRatio || 1, 3);
      if (canvas.width !== Math.round(w * ratio)) canvas.width = Math.round(w * ratio);
      if (canvas.height !== Math.round(hh * ratio)) canvas.height = Math.round(hh * ratio);
      const ctx = canvas.getContext('2d'), style = getComputedStyle(canvas);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, w, hh);
      const a = chartPadding, plotW = w - a.left - a.right, plotH = hh - a.top - a.bottom;
      let lo = Infinity, hi = -Infinity;
      for (const p of graph.points) { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); }
      const pad = hi === lo ? Math.max(1, Math.abs(hi) * 0.08) : (hi - lo) * 0.1;
      lo -= pad; hi += pad;
      const x = i => a.left + (graph.count > 1 ? i / (graph.count - 1) : 0.5) * plotW;
      const y = v => a.top + (hi - v) / (hi - lo) * plotH;
      const line = (x0, y0, x1, y1) => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); };
      ctx.font = '11px system-ui'; ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
      ctx.strokeStyle = style.getPropertyValue('--line'); ctx.fillStyle = style.getPropertyValue('--ink-2');
      let ticks = 4;
      for (let i = 0; i <= ticks; i++) {
        const yy = a.top + i * plotH / ticks, tick = hi - i * (hi - lo) / ticks;
        line(a.left, yy, w - a.right, yy);
        const label = Math.abs(tick) >= 100000 ? tick.toExponential(1) : String(Number(tick.toFixed(2)));
        ctx.fillText(label, a.left - 7, yy, a.left - 10);
      }
      ctx.textAlign = 'center';
      ticks = Math.min(graph.count - 1, Math.max(1, Math.floor(plotW / 72)));
      for (let i = 0; i <= ticks; i++) {
        const f = ticks ? Math.round((graph.count - 1) * i / ticks) : 0;
        line(x(f), a.top, x(f), hh - a.bottom);
        ctx.fillText(String(f + 1), x(f), hh - 11);
      }
      ctx.strokeStyle = style.getPropertyValue('--flag'); ctx.lineWidth = 2.5; ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const [i, p] of graph.points.entries()) { if (i) ctx.lineTo(x(p.i), y(p.v)); else ctx.moveTo(x(p.i), y(p.v)); }
      ctx.stroke();
      ctx.lineWidth = 1; ctx.strokeStyle = style.getPropertyValue('--ink-2');
      ctx.setLineDash([3, 4]); line(x(Doc.fi), a.top, x(Doc.fi), hh - a.bottom); ctx.setLineDash([]);
      ctx.fillStyle = style.getPropertyValue('--flag');
      const ct = context(), factor = MegaChannels.channels[graph.id].factor || 1;
      for (const q of keys) {
        const xx = x(q.i), yy = y((q.k[graph.id] ?? ct.base[graph.id]) * factor);
        ctx.beginPath(); ctx.moveTo(xx, yy - 4.5); ctx.lineTo(xx + 4.5, yy); ctx.lineTo(xx, yy + 4.5); ctx.lineTo(xx - 4.5, yy); ctx.closePath(); ctx.fill();
      }
      ctx.fillStyle = style.getPropertyValue('--ink');
      const active = Mega.keyAt(ct.track, Doc.fi) || Mega.valueAt(ct.track, Doc.fi, ct.base);
      ctx.beginPath(); ctx.arc(x(Doc.fi), y((active[graph.id] ?? ct.base[graph.id]) * factor), 4, 0, TAU); ctx.fill();
    }
    const scrub = e => {
      const box = canvas.getBoundingClientRect(), span = box.width - chartPadding.left - chartPadding.right;
      const u = clamp((e.clientX - box.left - chartPadding.left) / span, 0, 1);
      go(Math.round(u * (project.frames.length - 1)));
    };
    canvas.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      scrub(e);
    });
    canvas.addEventListener('pointermove', e => { if (canvas.hasPointerCapture(e.pointerId)) scrub(e); });
    canvas.addEventListener('keydown', e => {
      const frames = { ArrowLeft: Math.max(0, Doc.fi - 1), ArrowRight: Math.min(project.frames.length - 1, Doc.fi + 1), Home: 0, End: project.frames.length - 1 };
      if (Object.hasOwn(frames, e.key)) { e.preventDefault(); go(frames[e.key]); }
    });
    frame.addEventListener('change', () => { if (frame.reportValidity()) go(frame.valueAsNumber - 1); });
    to.addEventListener('input', validateMove);
    to.addEventListener('keydown', e => { if (e.key === 'Enter' && !move.disabled) moveKey(); });
    value.addEventListener('keydown', e => { if (e.key === 'Enter') saveKey(); });
    channel.addEventListener('change', refresh);
    target.addEventListener('change', updateChannels);
    setEase.addEventListener('change', () => {
      const ct = context(), id = Mega.idOf(Doc.fi);
      if (setEase.disabled || !ct.track?.keys[id]) return;
      Mega.editTrack(ct, MegaChannels.channels[channel.value].label + ' timing', tr => {
        const key = { ...tr.keys[id] }, overrides = { ...key.channelEase };
        if (setEase.value === 'inherit') delete overrides[channel.value];
        else overrides[channel.value] = setEase.value;
        if (Object.keys(overrides).length) key.channelEase = overrides;
        else delete key.channelEase;
        tr.keys[id] = key;
      });
      refresh();
    });
    updateChannels();
    observer.observe(canvas);
    return dialog;
  },

  /* Sample every segment with the renderer's Ease function. Include both sides of step keys even in long shots. */
  points(keys, id, initial, count, factor) {
    const value = q => (q.k[id] ?? initial) * factor;
    if (!keys.length) return [{ i: 0, v: initial * factor }, { i: count - 1, v: initial * factor }];
    const out = [{ i: 0, v: value(keys[0]) }, { i: keys[0].i, v: value(keys[0]) }];
    for (let i = 1; i < keys.length; i++) {
      const a = keys[i - 1], b = keys[i], va = value(a), vb = value(b);
      const length = b.i - a.i, steps = Math.max(2, Math.ceil(500 * length / Math.max(1, count - 1)));
      const ease = Mega.easeFor(a.k, id);
      if (ease === 'hold') out.push({ i: b.i, v: va });
      else for (let j = 1; j < steps; j++) {
        const t = j / steps;
        out.push({ i: a.i + t * length, v: va + (vb - va) * Ease.at(ease, t) });
      }
      out.push({ i: b.i, v: vb });
    }
    out.push({ i: count - 1, v: value(keys[keys.length - 1]) });
    return out;
  },
};
