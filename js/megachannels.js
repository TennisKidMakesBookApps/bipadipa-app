'use strict';

/* A touch-editable frame/value graph for the transform tracks used by the stage and exporter. */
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
    const target = h('select', { class: 'inp', 'aria-label': 'Track' }, h('option', { value: 'camera' }, 'Camera'),
      targets.map(l => h('option', { value: l.id }, names(l))));
    const current = Mega.target();
    target.value = initialTrack === 'camera' || (!initialTrack && Tools.id === 'camera') || !targets.includes(current) ? 'camera' : current.id;
    const channel = h('select', { class: 'inp', 'aria-label': 'Channel' });
    const number = (label, min) => h('input', { type: 'number', class: 'inp', 'aria-label': label, min, step: 1, required: true });
    const frame = number('Selected frame', 1), value = number('Channel value'), to = number('Destination frame', 1);
    value.step = 'any';
    const status = h('p', { class: 'mc-status', 'aria-live': 'polite' });
    const unit = h('span', { class: 'mc-unit' });
    const canvas = h('canvas', { class: 'mc-plot', role: 'slider', tabindex: 0,
      'aria-label': 'Function graph playhead', 'aria-valuemin': 1 });
    const action = (label, fn, cls = '') => h('button', { type: 'button', class: 'btn ' + cls, onclick: fn }, label);
    const field = (label, element) => h('div', { class: 'mc-field' }, h('span', null, label), element);
    const step = (label, ic, fn) => h('button', {
      type: 'button', class: 'btn mc-step', 'aria-label': label, title: label, onclick: fn,
    }, icon(ic));
    const go = (i, follow = true) => {
      if (!Number.isInteger(i) || i < 0 || i >= project.frames.length) return;
      if (follow && (i < first || i > last())) first = clamp(i - Math.floor(span / 2), 0, Math.max(0, project.frames.length - 1 - span));
      Doc.go(i);
      refresh();
    };
    const prev = action('Previous key', () => go(keys.filter(q => q.i < Doc.fi).pop()?.i));
    const next = action('Next key', () => go(keys.find(q => q.i > Doc.fi)?.i));
    const prevFrame = step('Previous frame', 'chevron-left', () => go(Doc.fi - 1));
    const nextFrame = step('Next frame', 'chevron-right', () => go(Doc.fi + 1));
    const lower = step('Lower value', 'minus', () => nudge(-1));
    const raise = step('Raise value', 'plus', () => nudge(1));
    const less = step('Zoom out', 'minus', () => zoom(2));
    const more = step('Zoom in', 'plus', () => zoom(0.5));
    const fit = action('Fit all', () => { first = 0; span = Infinity; refresh(); });
    const range = h('span', { class: 'mc-range' });
    const save = action('Add key', saveKey, 'mc-apply');
    const remove = action('Delete key', deleteKey, 'danger');
    const move = action('Move key', moveKey);
    const copy = action('Copy key', copyKey);
    const paste = action('Paste key', pasteKey);
    const handles = action('Curve handles', editCurve);
    const inherit = h('option', { value: 'inherit' }, 'Use key timing');
    const setEase = h('select', { class: 'inp', 'aria-label': 'Interpolation to next key' }, inherit,
      Ease.NAMES.map(([id, label]) => h('option', { value: id }, label)),
      h('option', { value: 'custom', disabled: true }, 'Custom curve'));
    const body = h('div', { class: 'mc-channels-body' },
      h('div', { class: 'mc-pair' }, field('Track', target), field('Channel', channel)),
      h('div', { class: 'mc-graph' },
        h('div', { class: 'mc-zoom' }, range, less, more, fit),
        canvas,
        h('p', { class: 'mc-hint' }, 'Drag across the graph to scrub. Drag a diamond sideways to move its key or vertically to change its value.')),
      h('div', { class: 'mc-nav' }, prev,
        field('Frame', h('div', { class: 'mc-stepper' }, prevFrame, frame, nextFrame)), next),
      h('div', { class: 'mc-data' },
        field('Value', h('div', { class: 'mc-stepper' }, lower, h('span', { class: 'mc-input-wrap' }, value, unit), raise)),
        field('Timing to next key', setEase), save, handles),
      h('div', { class: 'mc-retime' }, field('Move key to frame', to), move, copy, paste, remove),
      status);
    const chartPadding = { left: 56, right: 16, top: 15, bottom: 25 };
    let keys = [], graph = null, geometry = null, drag = null, readOnly = false, trackStatus = '';
    let first = 0, span = Infinity;
    const last = () => Math.min(first + span, project.frames.length - 1);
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
      first = Math.min(first, Math.max(0, project.frames.length - 1 - span));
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
      lower.disabled = raise.disabled = readOnly;
      remove.disabled = to.disabled = !key || readOnly;
      prev.disabled = !keys.some(q => q.i < Doc.fi);
      next.disabled = !keys.some(q => q.i > Doc.fi);
      prevFrame.disabled = !Doc.fi;
      nextFrame.disabled = Doc.fi + 1 >= project.frames.length;
      setEase.disabled = handles.disabled = !key || readOnly || !keys.some(q => q.i > Doc.fi);
      const clip = MegaChannels.clip;
      copy.disabled = !key;
      paste.disabled = readOnly || !clip || clip.projectId !== project.id || clip.kind !== ct.kind;
      paste.textContent = key ? 'Replace key' : 'Paste key';
      less.disabled = fit.disabled = first === 0 && last() === project.frames.length - 1;
      more.disabled = last() - first < 3;
      range.textContent = first === last() ? 'Frame ' + (first + 1) : 'Frames ' + (first + 1) + '–' + (last() + 1);
      const from = key || keys.filter(q => q.i < Doc.fi).pop()?.k;
      const override = from?.channelEase?.[channel.value];
      inherit.textContent = 'Use key timing (' + Ease.label(from?.e || 'smooth') + ')';
      setEase.value = Array.isArray(override) ? 'custom' : override || 'inherit';
      const here = key ? 'Keyframe' : keys.length ? 'In-between' : 'No keys';
      trackStatus = readOnly ? 'This track is locked.' : here + ' · ' + keys.length + (keys.length === 1 ? ' key' : ' keys') + ' on this track.';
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
    function zoom(factor) {
      const nextSpan = Math.max(2, Math.round((last() - first) * factor));
      span = nextSpan >= project.frames.length - 1 ? Infinity : nextSpan;
      first = clamp(Doc.fi - Math.floor(nextSpan / 2), 0, Math.max(0, project.frames.length - 1 - span));
      refresh();
    }
    function nudge(delta) {
      if (readOnly) return;
      const spec = MegaChannels.channels[channel.value], current = value.valueAsNumber;
      if (!Number.isFinite(current)) return;
      value.value = Number(clamp(current + delta, spec.min ?? -Infinity, spec.max ?? Infinity).toFixed(5));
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
    function copyKey() {
      const ct = context(), key = Mega.keyAt(ct.track, Doc.fi);
      if (!key) return;
      MegaChannels.clip = { projectId: project.id, kind: ct.kind, key };
      refresh();
      status.textContent = 'Copied all channels at frame ' + (Doc.fi + 1) + '.';
    }
    function pasteKey() {
      const clip = MegaChannels.clip, ct = context();
      if (paste.disabled || !clip || clip.kind !== ct.kind) return;
      const id = Mega.idOf(Doc.fi);
      Mega.editTrack(ct, 'Paste transform key', tr => {
        if (ct.kind === 'peg' && !ct.track) {
          const peg = Mega.newPeg(ct.owner, Doc.fi);
          tr.px = peg.px; tr.py = peg.py;
        }
        tr.keys[id] = { ...clip.key };
      });
      refresh();
    }
    function deleteKey() {
      const ct = context(), id = Mega.idOf(Doc.fi);
      if (readOnly || !ct.track?.keys[id]) return;
      Mega.editTrack(ct, 'Delete transform key', tr => { delete tr.keys[id]; });
      refresh();
    }
    function moveKey() { moveTo(to.valueAsNumber - 1); }
    function moveTo(dest, source = Doc.fi) {
      const ct = context(), from = Mega.idOf(source), end = Mega.idOf(dest);
      if (readOnly || !end || !ct.track?.keys[from] || ct.track.keys[end]) return;
      Mega.editTrack(ct, 'Move transform key', tr => {
        tr.keys[end] = tr.keys[from];
        delete tr.keys[from];
      });
      go(dest);
    }
    function applyEase(ease) {
      const ct = context(), id = Mega.idOf(Doc.fi), channelId = channel.value;
      if (setEase.disabled || !ct.track?.keys[id]) return;
      Mega.editTrack(ct, MegaChannels.channels[channelId].label + ' timing', tr => {
        const key = { ...tr.keys[id] }, overrides = { ...key.channelEase };
        if (ease === 'inherit') delete overrides[channelId];
        else overrides[channelId] = ease;
        if (Object.keys(overrides).length) key.channelEase = overrides;
        else delete key.channelEase;
        tr.keys[id] = key;
      });
      refresh();
    }
    function editCurve() {
      const key = Mega.keyAt(context().track, Doc.fi), nextKey = keys.find(q => q.i > Doc.fi);
      if (!key || !nextKey || handles.disabled) return;
      MegaChannels.curve(Mega.easeFor(key, channel.value), Doc.fi + 1, nextKey.i + 1, applyEase);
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
      const a = chartPadding, plotW = Math.max(1, w - a.left - a.right), plotH = Math.max(1, hh - a.top - a.bottom);
      const end = last(), ct = context(), spec = MegaChannels.channels[graph.id], factor = spec.factor || 1;
      const shown = pose => (pose[graph.id] ?? ct.base[graph.id]) * factor;
      const edge = i => shown(Mega.keyAt(ct.track, i) || Mega.valueAt(ct.track, i, ct.base));
      let lo = Math.min(edge(first), edge(end)), hi = Math.max(edge(first), edge(end));
      for (const p of graph.points) if (p.i >= first && p.i <= end) { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); }
      const defaultRange = graph.id === 'x' ? project.width / 10 : graph.id === 'y' ? project.height / 10 : 24;
      const pad = hi === lo ? Math.max(defaultRange, Math.abs(hi) * 0.08) : (hi - lo) * 0.1;
      lo = drag ? drag.geometry.lo : lo - pad;
      hi = drag ? drag.geometry.hi : hi + pad;
      const x = i => a.left + (end > first ? (i - first) / (end - first) : 0.5) * plotW;
      const y = v => a.top + (hi - v) / (hi - lo) * plotH;
      geometry = { x, y, lo, hi, perPixel: (hi - lo) / plotH, framesPerPixel: (end - first) / plotW, left: box.left, top: box.top };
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
      ticks = Math.min(end - first, Math.max(1, Math.floor(plotW / 72)));
      for (let i = 0; i <= ticks; i++) {
        const f = first + (ticks ? Math.round((end - first) * i / ticks) : 0);
        line(x(f), a.top, x(f), hh - a.bottom);
        ctx.fillText(String(f + 1), x(f), hh - 11);
      }
      let drawnKeys = keys, points = graph.points;
      if (drag?.axis && !drag.occupied && (drag.dest !== drag.from || drag.value !== drag.initial)) {
        drawnKeys = keys.map(q => q.i === drag.from ? { i: drag.dest, k: { ...q.k, [graph.id]: drag.value / factor } } : q).sort((a, b) => a.i - b.i);
        points = MegaChannels.points(drawnKeys, graph.id, ct.base[graph.id], graph.count, factor);
      }
      ctx.save();
      ctx.beginPath(); ctx.rect(a.left - 6, a.top - 6, plotW + 12, plotH + 12); ctx.clip();
      ctx.strokeStyle = style.getPropertyValue('--flag'); ctx.lineWidth = 2.5; ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const [i, p] of points.entries()) { if (i) ctx.lineTo(x(p.i), y(p.v)); else ctx.moveTo(x(p.i), y(p.v)); }
      ctx.stroke();
      ctx.lineWidth = 1; ctx.strokeStyle = style.getPropertyValue('--ink-2');
      ctx.setLineDash([3, 4]); line(x(Doc.fi), a.top, x(Doc.fi), hh - a.bottom); ctx.setLineDash([]);
      ctx.fillStyle = style.getPropertyValue('--flag');
      for (const q of drawnKeys) {
        const xx = x(q.i), yy = y(shown(q.k)), r = q.i === (drag?.dest ?? Doc.fi) ? 7 : 5;
        ctx.beginPath(); ctx.moveTo(xx, yy - r); ctx.lineTo(xx + r, yy); ctx.lineTo(xx, yy + r); ctx.lineTo(xx - r, yy); ctx.closePath(); ctx.fill();
      }
      if (!drag && !Mega.keyAt(ct.track, Doc.fi)) {
        ctx.fillStyle = style.getPropertyValue('--ink');
        ctx.beginPath(); ctx.arc(x(Doc.fi), y(edge(Doc.fi)), 4, 0, TAU); ctx.fill();
      }
      ctx.restore();
    }
    const scrub = e => {
      if (!geometry) return;
      const position = first + (e.clientX - geometry.left - chartPadding.left) * geometry.framesPerPixel;
      const fi = clamp(Math.round(position), first, last());
      if (fi !== Doc.fi) go(fi, false);
    };
    canvas.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0 || !geometry) return;
      canvas.setPointerCapture(e.pointerId);
      const ct = context(), factor = MegaChannels.channels[graph.id].factor || 1;
      const px = e.clientX - geometry.left, py = e.clientY - geometry.top;
      let hit = null, best = e.pointerType === 'mouse' ? 12 : 22;
      for (const q of keys) if (q.i >= first && q.i <= last()) {
        const n = (q.k[graph.id] ?? ct.base[graph.id]) * factor;
        const distance = Math.hypot(px - geometry.x(q.i), py - geometry.y(n));
        if (distance < best) { best = distance; hit = { i: q.i, n }; }
      }
      if (!hit) { scrub(e); return; }
      go(hit.i, false);
      if (!readOnly) drag = { pointer: e.pointerId, geometry, from: hit.i, dest: hit.i, initial: hit.n, value: hit.n,
        x: e.clientX, y: e.clientY, axis: '' };
    });
    canvas.addEventListener('pointermove', e => {
      if (!canvas.hasPointerCapture(e.pointerId)) return;
      if (!drag) { scrub(e); return; }
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.axis && Math.hypot(dx, dy) < 7) return;
      if (!drag.axis) drag.axis = Math.abs(dx) > Math.abs(dy) ? 'time' : 'value';
      if (drag.axis === 'time') {
        drag.dest = clamp(drag.from + Math.round(dx * drag.geometry.framesPerPixel), first, last());
        drag.occupied = drag.dest !== drag.from && keys.some(q => q.i === drag.dest);
        status.textContent = drag.occupied ? 'Frame ' + (drag.dest + 1) + ' already has a key.' : 'Move key to frame ' + (drag.dest + 1);
      } else {
        const spec = MegaChannels.channels[graph.id];
        const n = clamp(drag.initial - dy * drag.geometry.perPixel, spec.min ?? -Infinity, spec.max ?? Infinity);
        drag.value = Number(n.toFixed(2));
        value.value = drag.value;
        status.textContent = 'Frame ' + (drag.from + 1) + ' · ' + drag.value + ' ' + spec.unit;
      }
      draw();
    });
    function finishDrag(e, commit) {
      if (!drag || drag.pointer !== e.pointerId) return;
      const { from, dest, initial, value: nextValue, occupied } = drag;
      drag = null;
      if (!commit || occupied || (from === dest && initial === nextValue)) { refresh(); return; }
      const ct = context(), id = channel.value, spec = MegaChannels.channels[id];
      if (from !== dest) {
        moveTo(dest, from);
      } else {
        const frameId = Mega.idOf(from);
        if (!ct.track?.keys[frameId]) { refresh(); return; }
        Mega.editTrack(ct, 'Change ' + spec.label.toLowerCase() + ' key', tr => {
          tr.keys[frameId] = { ...tr.keys[frameId], [id]: nextValue / (spec.factor || 1) };
        });
        refresh();
      }
    }
    canvas.addEventListener('pointerup', e => finishDrag(e, true));
    canvas.addEventListener('pointercancel', e => finishDrag(e, false));
    canvas.addEventListener('lostpointercapture', e => finishDrag(e, false));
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
    setEase.addEventListener('change', () => applyEase(setEase.value));
    updateChannels();
    observer.observe(canvas);
    return dialog;
  },

  curve(ease, from, to, apply) {
    const initial = Ease.curve(ease), values = (initial || Ease.CURVES.smooth).slice();
    const canvas = h('canvas', { class: 'mc-timing-plot', width: 560, height: 260, role: 'img',
      'aria-label': 'Timing curve with adjustable start and end handles' });
    const pad = 28, width = canvas.width - 2 * pad, height = canvas.height - 2 * pad;
    const x = t => pad + t * width, y = t => pad + (1.6 - t) / 2.2 * height;
    const bounds = [[0, 1], [-0.6, 1.6], [0, 1], [-0.6, 1.6]];
    const names = ['Start time', 'Start progress', 'End time', 'End progress'];
    const controls = names.map((label, i) => UI.slider({
      label, min: bounds[i][0], max: bounds[i][1], step: 0.01, value: values[i],
      onInput: n => { values[i] = n; draw(); },
    }));
    const body = h('div', { class: 'mc-curve-body' },
      h('p', null, 'Frames ' + from + '–' + to + '. Adjust the handles to shape this channel’s timing.'),
      canvas, h('div', { class: 'mc-curve-controls' }, controls));
    const ctx = canvas.getContext('2d');
    function draw() {
      const css = getComputedStyle(canvas);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = css.getPropertyValue('--line'); ctx.lineWidth = 2;
      ctx.strokeRect(x(0), y(1), width, y(0) - y(1));
      ctx.strokeStyle = css.getPropertyValue('--flag'); ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(x(0), y(0));
      ctx.bezierCurveTo(x(values[0]), y(values[1]), x(values[2]), y(values[3]), x(1), y(1));
      ctx.stroke();
      ctx.strokeStyle = ctx.fillStyle = css.getPropertyValue('--ink-2'); ctx.lineWidth = 2;
      for (const i of [0, 2]) {
        const end = i / 2, xx = x(values[i]), yy = y(values[i + 1]);
        ctx.beginPath(); ctx.moveTo(x(end), y(end)); ctx.lineTo(xx, yy); ctx.stroke();
        ctx.beginPath(); ctx.arc(xx, yy, 9, 0, TAU); ctx.fill();
      }
    }
    const point = e => {
      const box = canvas.getBoundingClientRect();
      return { x: (e.clientX - box.left) * canvas.width / box.width, y: (e.clientY - box.top) * canvas.height / box.height };
    };
    let drag = null;
    canvas.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0) return;
      const p = point(e);
      const distance = i => Math.hypot(x(values[i]) - p.x, y(values[i + 1]) - p.y);
      const i = distance(0) <= distance(2) ? 0 : 2;
      drag = { pointer: e.pointerId, i, from: values.slice(), x: p.x, y: p.y };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', e => {
      if (!drag || drag.pointer !== e.pointerId) return;
      const p = point(e), i = drag.i;
      values[i] = Number(clamp(drag.from[i] + (p.x - drag.x) / width, 0, 1).toFixed(2));
      values[i + 1] = Number(clamp(drag.from[i + 1] - (p.y - drag.y) * 2.2 / height, -0.6, 1.6).toFixed(2));
      controls[i].set(values[i]); controls[i + 1].set(values[i + 1]); draw();
    });
    canvas.addEventListener('pointerup', e => { if (drag?.pointer === e.pointerId) drag = null; });
    canvas.addEventListener('lostpointercapture', e => {
      if (drag?.pointer !== e.pointerId) return;
      drag.from.forEach((v, i) => { values[i] = v; controls[i].set(v); });
      drag = null; draw();
    });
    const dialog = UI.modal({ title: 'Channel timing', cls: 'mc-dialog mc-curve-dialog', body,
      buttons: [{ label: 'Cancel' }, { label: 'Apply curve', primary: true, onClick: () => {
        if (!initial || values.some((v, i) => v !== initial[i])) apply(values.slice());
      } }] });
    draw();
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
