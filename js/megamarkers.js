'use strict';

// Frame IDs keep a timing note attached to its drawing when frames are reordered.
const MegaMarkers = {
  list() {
    const keys = Doc.p.settings.mega?.markers;
    return keys ? Mega.keyList({ keys }) : [];
  },

  write(fromId, toId, name) {
    if (!Doc.p || !Mega.on()) return false;
    const scene = Doc.p.settings.mega || {};
    const markers = { ...scene.markers };
    if (fromId && !markers[fromId]) return false;
    if (toId && ((!name || !name.trim()) || (toId !== fromId && markers[toId]) ||
      !Doc.p.frames.some((frame) => frame.id === toId))) return false;
    if (fromId === toId && markers[toId] === name) return true;
    if (fromId) delete markers[fromId];
    if (toId) markers[toId] = name.trim().slice(0, 80);
    const label = !toId ? 'Remove marker' : fromId ? 'Edit marker' : 'Add marker';
    Doc.change(label, () => { Doc.p.settings.mega = { ...scene, markers }; });
    return true;
  },

  drawRuler(fragment, timeline) {
    const list = this.list();
    for (let j = 0; j < list.length; j++) {
      const { i, k: name } = list[j];
      const start = timeline.starts[i];
      const end = j + 1 < list.length ? timeline.starts[list[j + 1].i] : timeline.starts[Doc.p.frames.length];
      const width = Math.max(9, Math.min(128, (end - start) * timeline.slot - 3));
      const label = name + ' · Frame ' + (i + 1);
      fragment.append(h('button', { class: 'mp-ruler-marker', title: label, 'aria-label': label,
        style: { left: timeline.columnLeft(start * timeline.slot + 2), maxWidth: width + 'px' },
        onpointerdown: (event) => event.stopPropagation(),
        onclick: () => { Player.stop(); Doc.go(i); } }, name));
    }
  },

  open() {
    if (!Doc.p || !Mega.on()) return;
    Player.stop();
    const project = Doc.p;
    let selected = null;
    const frame = h('input', { type: 'number', class: 'inp', min: 1, max: project.frames.length, step: 1, required: true });
    const name = h('input', { type: 'text', class: 'inp', maxlength: 80, placeholder: 'e.g. Foot contact', required: true });
    const save = h('button', { class: 'primary', type: 'submit' }, 'Add marker');
    const status = h('p', { class: 'mg-note', role: 'status' });
    const list = h('div', { class: 'mp-marker-list' });
    const pick = (i, existing) => {
      selected = existing ? project.frames[i].id : null;
      frame.value = i + 1;
      name.value = selected ? project.settings.mega.markers[selected] : '';
      save.textContent = selected ? 'Save changes' : 'Add marker';
      status.textContent = '';
    };
    const render = () => {
      const marks = this.list();
      const rows = marks.map(({ i, k }) => {
        const id = project.frames[i].id;
        return h('div', { class: 'mp-marker-row' },
          h('button', { class: 'mp-marker-jump', title: 'Go to frame ' + (i + 1),
            onclick: () => { Doc.go(i); pick(i, true); } }, h('b', null, i + 1), h('span', null, k)),
          h('button', { class: 'ib', 'aria-label': 'Edit ' + k, onclick: () => { pick(i, true); name.select(); } }, icon('edit')),
          h('button', { class: 'ib', 'aria-label': 'Remove ' + k, onclick: () => {
            if (this.write(id, null)) { if (selected === id) pick(Doc.fi, false); render(); }
          } }, icon('trash')));
      });
      list.replaceChildren(...(rows.length ? rows : [h('p', { class: 'mg-note' }, 'Give a frame a name to jump back to it on the timeline.')]));
    };
    const form = h('form', { class: 'mp-marker-form', onsubmit: (event) => {
      event.preventDefault();
      if (Doc.p !== project || !Mega.on()) return;
      const i = frame.valueAsNumber - 1, id = project.frames[i]?.id;
      if (!id || !name.value.trim()) { status.textContent = 'Enter a frame number and a name.'; return; }
      if (!this.write(selected, id, name.value.trim())) { status.textContent = 'That frame already has a marker.'; return; }
      Doc.go(i); pick(i, true); render(); status.textContent = 'Saved on frame ' + (i + 1) + '.';
    } }, h('label', null, 'Frame', frame), h('label', null, 'Marker name', name),
      h('div', { class: 'mg-row' }, save, h('button', { class: 'btn', type: 'button', onclick: () => { pick(Doc.fi, false); name.focus(); } }, 'New marker')));
    pick(Doc.fi, !!project.settings.mega?.markers?.[Doc.frame.id]);
    render();
    UI.modal({ title: 'Scene markers', cls: 'mg-modal mp-marker-dialog', body: h('div', null, form, status, list) });
  },
};
