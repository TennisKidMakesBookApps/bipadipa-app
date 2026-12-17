'use strict';

/**
 * Icons — inline SVG line icons on a 24×24 grid (Lucide/Feather style).
 *
 *   button.innerHTML = Icons.play;
 *
 * Each value is a complete <svg> string drawn with stroke="currentColor", so it
 * takes the text colour of its container; size it with CSS (e.g. width/height: 1.25em).
 */
const Icons = (() => {
  const F = ' fill="currentColor"';

  const fmt = (n) => String(Math.round(n * 100) / 100);

  /** Points on a circle; angle 0 = straight up, increasing clockwise. */
  const polar = (cx, cy, r, deg) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  };

  const polyPath = (pts) => 'M' + pts.map(([x, y]) => fmt(x) + ' ' + fmt(y)).join('L') + 'z';

  const regularPolygon = (cx, cy, r, sides) =>
    polyPath(Array.from({ length: sides }, (_, i) => polar(cx, cy, r, (360 / sides) * i)));

  const starPath = (cx, cy, rOuter, rInner, points) =>
    polyPath(Array.from({ length: points * 2 }, (_, i) =>
      polar(cx, cy, i % 2 ? rInner : rOuter, (180 / points) * i)));

  /** Cog outline: `teeth` flat-topped teeth between radii rIn and rOut. */
  const gearPath = (cx, cy, rOut, rIn, teeth, halfTop, halfBase) => {
    const step = 360 / teeth;
    const pt = (r, deg) => polar(cx, cy, r, deg).map(fmt).join(' ');
    let d = '';
    for (let i = 0; i < teeth; i++) {
      const c = i * step;
      d += (i ? 'L' : 'M') + pt(rIn, c - halfBase) +
        'L' + pt(rOut, c - halfTop) +
        'A' + rOut + ' ' + rOut + ' 0 0 1 ' + pt(rOut, c + halfTop) +
        'L' + pt(rIn, c + halfBase) +
        'A' + rIn + ' ' + rIn + ' 0 0 1 ' + pt(rIn, c + step - halfBase);
    }
    return d + 'z';
  };

  const body = {
    // ------------------------------------------------------------ drawing tools
    brush:
      '<path d="M9.5 11.5 17.8 3.2a2.12 2.12 0 0 1 3 3l-8.3 8.3"/>' +
      '<path d="M8 12.5a3.5 3.5 0 0 1 3.5 3.5c0 2.8-2.5 5-5.5 5-1.5 0-3-.5-4-1.5 1.2-.3 2-1.2 2-2.5A4.5 4.5 0 0 1 8 12.5z"/>',
    pencil:
      '<path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5z"/><path d="m15 5 4 4"/>',
    eraser:
      '<path d="M7 21 3.4 17.4a2 2 0 0 1 0-2.8l10-10a2 2 0 0 1 2.8 0l4.4 4.4a2 2 0 0 1 0 2.8L11.4 21z"/>' +
      '<path d="M21 21H7"/><path d="m7.6 10.4 7.2 7.2"/>',
    lasso:
      '<path d="M4.3 15.4C2.8 14 2 12.1 2 10c0-4.4 4.5-8 10-8s10 3.6 10 8-4.5 8-10 8c-1.6 0-3.1-.3-4.4-.8"/>' +
      '<circle cx="5.5" cy="17" r="2"/><path d="M5.5 19c0 1.5-.8 2.5-2 3"/>',
    bucket:
      '<path d="m19 11-8-8-8.3 8.3a2 2 0 0 0 0 2.8l5.2 5.2a2 2 0 0 0 2.8 0z"/><path d="m5 2 5 5"/>' +
      '<path d="M2.4 13H17"/><path d="M22 20.5a2 2 0 0 1-4 0c0-1.5 2-3.5 2-3.5s2 2 2 3.5z"/>',
    text: '<path d="M4 7V4h16v3"/><path d="M12 4v16"/><path d="M9 20h6"/>',
    figure: '<circle cx="12" cy="4.5" r="2.3"/><path d="M12 7v7"/><path d="m12 14-4 7"/><path d="m12 14 4 7"/><path d="m6 9 6 1.5 6-1.5"/><circle cx="12" cy="14" r="1" fill="currentColor"/>',
    camera: '<path d="M3 8a2 2 0 0 1 2-2h2.5l1.5-2h6l1.5 2H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.5" r="3.5"/>',
    move: '<path d="M12 2v20M2 12h20"/><path d="m9 5 3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3"/>',
    curve: '<path d="M3 20C9 20 8 4 21 4"/><circle cx="3" cy="20" r="1.6" fill="currentColor"/><circle cx="21" cy="4" r="1.6" fill="currentColor"/><path d="M3 20h5M21 4h-5" stroke-dasharray="2 2"/>',
    mouth: '<path d="M3 11c3 -3 15 -3 18 0c-3 6 -15 6 -18 0z"/><path d="M3 11c5 2 13 2 18 0"/>',
    bulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-4 10.5c.8.8 1 1.6 1 2.5h6c0-.9.2-1.7 1-2.5A6 6 0 0 0 12 3z"/>',
    rain: '<path d="M7 15a4 4 0 0 1 .5-8 5.5 5.5 0 0 1 10.5 1.5A3.5 3.5 0 0 1 17.5 15"/><path d="m8 18-1 3M12 17l-1 4M16 18l-1 3"/>',
    depth: '<rect x="2" y="9" width="12" height="12" rx="1.5"/><rect x="6" y="5" width="12" height="12" rx="1.5"/><rect x="10" y="2" width="12" height="12" rx="1.5"/>',
    dial: '<circle cx="12" cy="12" r="9"/><path d="M12 12 7.5 7.5"/><path d="M12 3v2M21 12h-2M12 21v-2M3 12h2"/>',
    bend: '<path d="M6 21c0-8 4-12 12-14"/><path d="m15 4 3 3-3 3"/>',
    tween: '<rect x="2" y="6" width="6" height="12" rx="1.5"/><rect x="16" y="6" width="6" height="12" rx="1.5"/><circle cx="10.5" cy="12" r="1" fill="currentColor"/><circle cx="13.5" cy="12" r="1" fill="currentColor"/>',
    characters: '<circle cx="9" cy="7" r="3.5"/><path d="M2.5 21v-1.5A4.5 4.5 0 0 1 7 15h4a4.5 4.5 0 0 1 4.5 4.5V21"/><path d="M16 3.6a3.5 3.5 0 0 1 0 6.8"/><path d="M21.5 21v-1.5a4.5 4.5 0 0 0-3.3-4.3"/>',
    ruler: '<g transform="rotate(-45 12 12)"><rect x="2" y="7.5" width="20" height="9" rx="1.3"/><path d="M6 8v4m4-4v2.5M14 8v4m4-4v2.5"/></g>',
    shapes:
      '<path d="M12 2.5 16.5 10h-9z"/><rect x="3" y="14" width="7" height="7" rx="1"/>' +
      '<circle cx="17.5" cy="17.5" r="3.5"/>',
    line: '<path d="M6.4 17.6 17.6 6.4"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="5" r="2"/>',
    rect: '<rect x="3" y="5" width="18" height="14" rx="2"/>',
    ellipse: '<ellipse cx="12" cy="12" rx="9.5" ry="7"/>',
    triangle: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
    star: `<path d="${starPath(12, 12.6, 10, 5, 5)}"/>`,
    arrow: '<path d="M5 19 19 5"/><path d="M9 5h10v10"/>',
    polygon: `<path d="${regularPolygon(12, 12.6, 10, 5)}"/>`,
    eyedropper:
      '<path d="m10.5 7.5 6 6"/><path d="M11.5 8.5 16 4a2.83 2.83 0 0 1 4 4l-4.5 4.5"/>' +
      '<path d="M12.5 9.5 4 18l-1 3 3-1 8.5-8.5"/>',
    hand:
      '<path d="M6 14V6a2 2 0 0 1 4 0v5"/><path d="M10 10V4a2 2 0 0 1 4 0v6"/>' +
      '<path d="M14 10V5.5a2 2 0 0 1 4 0V11"/>' +
      '<path d="M18 9a2 2 0 0 1 4 0v5a8 8 0 0 1-8 8h-1.5c-2.5 0-4.2-.8-5.7-2.3l-3.4-3.4a2 2 0 0 1 2.8-2.8l1.6 1.6"/>',
    wand:
      '<path d="m3 21 9.5-9.5"/><path d="M16.5 2.5v2"/><path d="M16.5 10.5v2"/><path d="M11.5 7.5h2"/>' +
      '<path d="M19.5 7.5h2"/><path d="m13 4 1.2 1.2"/><path d="m20 4-1.2 1.2"/><path d="m20 11-1.2-1.2"/>',
    'select-rect':
      '<path d="M5 3a2 2 0 0 0-2 2"/><path d="M19 3a2 2 0 0 1 2 2"/><path d="M21 19a2 2 0 0 1-2 2"/>' +
      '<path d="M5 21a2 2 0 0 1-2-2"/><path d="M9 3h1"/><path d="M9 21h1"/><path d="M14 3h1"/>' +
      '<path d="M14 21h1"/><path d="M3 9v1"/><path d="M21 9v1"/><path d="M3 14v1"/><path d="M21 14v1"/>',

    // ------------------------------------------------------------ history & playback
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
    play: `<path d="M6 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L7.5 3.64A1 1 0 0 0 6 4.5z"${F}/>`,
    pause: `<rect x="5.5" y="4" width="3" height="16" rx="1"${F}/><rect x="15.5" y="4" width="3" height="16" rx="1"${F}/>`,
    stop: `<rect x="5" y="5" width="14" height="14" rx="2"${F}/>`,
    prev: '<path d="M6 5v14"/><path d="m17 6-6 6 6 6"/>',
    next: '<path d="M18 5v14"/><path d="m7 6 6 6-6 6"/>',
    first: `<path d="M5 4.5v15"/><path d="M19 5.3v13.4a1 1 0 0 1-1.55.83L8.2 12.83a1 1 0 0 1 0-1.66l9.25-6.7A1 1 0 0 1 19 5.3z"${F}/>`,
    last: `<path d="M19 4.5v15"/><path d="M5 5.3v13.4a1 1 0 0 0 1.55.83l9.25-6.7a1 1 0 0 0 0-1.66L6.55 4.47A1 1 0 0 0 5 5.3z"${F}/>`,
    loop:
      '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/>' +
      '<path d="M21 13v1a4 4 0 0 1-4 4H3"/>',

    // ------------------------------------------------------------ editing & navigation
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    trash:
      '<path d="M3 6h18"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>' +
      '<path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/>',
    copy:
      '<rect x="8" y="8" width="13" height="13" rx="2"/>' +
      '<path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>',
    cut:
      '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.12 15.88"/>' +
      '<path d="M14.47 14.48 20 20"/><path d="M8.12 8.12 12 12"/>',
    paste:
      '<rect x="8" y="2" width="8" height="4" rx="1"/>' +
      '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>' +
      '<path d="M9 12h6"/><path d="M9 16h4"/>',
    'paste-next':
      '<rect x="6" y="2" width="8" height="4" rx="1"/>' +
      '<path d="M14 4h2a2 2 0 0 1 2 2v3"/><path d="M9 22H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>' +
      '<path d="M10 16h12"/><path d="m17 11 5 5-5 5"/>',
    duplicate:
      '<rect x="8" y="8" width="13" height="13" rx="2"/>' +
      '<path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>' +
      '<path d="M14.5 11.5v6"/><path d="M11.5 14.5h6"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    more: `<circle cx="5" cy="12" r="1"${F}/><circle cx="12" cy="12" r="1"${F}/><circle cx="19" cy="12" r="1"${F}/>`,
    'more-v': `<circle cx="12" cy="5" r="1"${F}/><circle cx="12" cy="12" r="1"${F}/><circle cx="12" cy="19" r="1"${F}/>`,
    menu: '<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/>',
    grip: `<circle cx="9" cy="6" r="1.3"${F}/><circle cx="15" cy="6" r="1.3"${F}/><circle cx="9" cy="12" r="1.3"${F}/><circle cx="15" cy="12" r="1.3"${F}/><circle cx="9" cy="18" r="1.3"${F}/><circle cx="15" cy="18" r="1.3"${F}/>`,
    share: '<path d="M12 3v12"/><path d="m8 7 4-4 4 4"/><path d="M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8"/>',
    back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    'chevron-up': '<path d="m18 15-6-6-6 6"/>',
    'chevron-left': '<path d="m15 18-6-6 6-6"/>',
    'chevron-right': '<path d="m9 18 6-6-6-6"/>',

    // ------------------------------------------------------------ files, media, panels
    settings: `<path d="${gearPath(12, 12, 10, 7.2, 8, 8, 12)}"/><circle cx="12" cy="12" r="3"/>`,
    export:
      '<path d="M8 8H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-2"/>' +
      '<path d="M12 15V2"/><path d="m8 6 4-4 4 4"/>',
    download:
      '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
    upload:
      '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
    folder:
      '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z"/>',
    save:
      '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>' +
      '<path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/>',
    image:
      '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/>' +
      '<path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
    film:
      '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18"/><path d="M17 3v18"/>' +
      '<path d="M3 12h18"/><path d="M3 7.5h4"/><path d="M3 16.5h4"/><path d="M17 7.5h4"/><path d="M17 16.5h4"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    mic:
      '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1"/>' +
      '<path d="M12 18v4"/><path d="M8 22h8"/>',
    volume: '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>',
    mute: '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="m22 9-6 6"/><path d="m16 9 6 6"/>',
    layers: '<path d="M12 2 2 7l10 5 10-5z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
    eye:
      '<path d="M2 12A10.64 10.64 0 0 1 22 12A10.64 10.64 0 0 1 2 12z"/><circle cx="12" cy="12" r="3"/>',
    'eye-off':
      '<path d="M7.95 5.8A10.64 10.64 0 0 1 22 12a10.64 10.64 0 0 1-3.22 4.56"/>' +
      '<path d="M16.05 18.2A10.64 10.64 0 0 1 2 12a10.64 10.64 0 0 1 3.22-4.56"/>' +
      '<path d="M12.85 14.88A3 3 0 0 1 9.12 11.15"/><path d="M11.15 9.12a3 3 0 0 1 3.73 3.73"/>' +
      '<path d="m3 3 18 18"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/><path d="M12 15v2"/>',
    unlock:
      '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.76-1.37"/><path d="M12 15v2"/>',
    onion:
      '<circle cx="16" cy="12" r="5.5"/>' +
      '<path d="M14.25 6.79A5.5 5.5 0 1 0 14.25 17.21" opacity=".6"/>' +
      '<path d="M10.75 6.79A5.5 5.5 0 1 0 10.75 17.21" opacity=".3"/>',
    grid:
      '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/>' +
      '<path d="M9 3v18"/><path d="M15 3v18"/>',
    frames:
      '<rect x="8.5" y="4" width="7" height="16" rx="1.5"/>' +
      '<rect x="2" y="7" width="3.5" height="10" rx="1"/><rect x="18.5" y="7" width="3.5" height="10" rx="1"/>',

    // ------------------------------------------------------------ transform & colour
    'flip-h':
      '<path d="M12 2v2"/><path d="M12 8v2"/><path d="M12 14v2"/><path d="M12 20v2"/>' +
      `<path d="M9 5.5v13L3 12z"${F}/><path d="M15 5.5v13l6-6.5z"/>`,
    'flip-v':
      '<path d="M2 12h2"/><path d="M8 12h2"/><path d="M14 12h2"/><path d="M20 12h2"/>' +
      `<path d="M5.5 9h13L12 3z"${F}/><path d="M5.5 15h13L12 21z"/>`,
    'rotate-cw': '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>',
    'rotate-ccw': '<path d="M3 12a9 9 0 1 0 2.64-6.36L3 8"/><path d="M3 3v5h5"/>',
    merge: '<path d="M12 2v13"/><path d="m8.5 11.5 3.5 3.5 3.5-3.5"/><path d="M7 13.5 2 16l10 5 10-5-5-2.5"/>',
    'arrow-up': '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
    'arrow-down': '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
    palette:
      '<path d="M12 2a10 10 0 0 0 0 20c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.2 0-1.1.9-2 2-2h2.2c2.7 0 4.8-2.2 4.8-4.8C22 6 17.5 2 12 2z"/>' +
      `<circle cx="7" cy="11" r=".5"${F}/><circle cx="9" cy="6.8" r=".5"${F}/>` +
      `<circle cx="14" cy="6.5" r=".5"${F}/><circle cx="17.5" cy="10" r=".5"${F}/>`,
    droplet:
      '<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5S12.5 5.5 12 2.5c-.5 3-2 5.9-4 7.5S5 13 5 15a7 7 0 0 0 7 7z"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    symmetry:
      '<path d="M12 2v2"/><path d="M12 6.5v2"/><path d="M12 11v2"/><path d="M12 15.5v2"/><path d="M12 20v2"/>' +
      '<path d="M9 19C4 18 2.5 13 3 6c4 .5 6.5 3 6.5 7.5"/><path d="M15 19c5-1 6.5-6 6-13-4 .5-6.5 3-6.5 7.5"/>',
    keyboard:
      '<rect x="2" y="5" width="20" height="14" rx="2"/>' +
      '<path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12.5h.01M10 12.5h.01M14 12.5h.01M18 12.5h.01"/>' +
      '<path d="M8 16h8"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    sun:
      '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/>' +
      '<path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/>' +
      '<path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
    home: '<path d="m3 10 9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
    edit:
      '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>' +
      '<path d="M18.4 2.6a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4z"/>',

    // ------------------------------------------------------------ misc
    sparkles:
      '<path d="M10 7Q11 13 17 14Q11 15 10 21Q9 15 3 14Q9 13 10 7z"/>' +
      `<path d="M18 2.5Q18.5 5.5 21.5 6Q18.5 6.5 18 9.5Q17.5 6.5 14.5 6Q17.5 5.5 18 2.5z"${F}/>` +
      '<path d="M5 3v4"/><path d="M3 5h4"/>',
    record: `<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="5"${F}/>`,
    'alpha-lock':
      '<rect x="3" y="10" width="18" height="12" rx="2"/><path d="M7 10V7a5 5 0 0 1 10 0v3"/>' +
      `<path d="M4 16v-4a1 1 0 0 1 1-1h7v5z"${F} stroke="none"/>` +
      `<path d="M20 16v4a1 1 0 0 1-1 1h-7v-5z"${F} stroke="none"/>`,
    sliders:
      '<path d="M3 5h9.5"/><path d="M16.5 5H21"/><circle cx="14.5" cy="5" r="2"/>' +
      '<path d="M3 12h3"/><path d="M10 12h11"/><circle cx="8" cy="12" r="2"/>' +
      '<path d="M3 19h11"/><path d="M18 19h3"/><circle cx="16" cy="19" r="2"/>',
    refresh:
      '<path d="M3 12a9 9 0 0 1 15.36-6.36L21 8"/><path d="M21 3v5h-5"/>' +
      '<path d="M21 12a9 9 0 0 1-15.36 6.36L3 16"/><path d="M3 21v-5h5"/>',
    crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>',
    'zoom-in':
      '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/><path d="M11 8v6"/><path d="M8 11h6"/>',
    'zoom-out': '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/><path d="M8 11h6"/>',
    fit:
      '<path d="M3 8V5a2 2 0 0 1 2-2h3"/><path d="M16 3h3a2 2 0 0 1 2 2v3"/>' +
      '<path d="M21 16v3a2 2 0 0 1-2 2h-3"/><path d="M8 21H5a2 2 0 0 1-2-2v-3"/>' +
      '<rect x="8" y="8" width="8" height="8" rx="1"/>',
    'fill-shape': `<rect x="4" y="4" width="16" height="16" rx="2"${F}/>`,
    'outline-shape': '<rect x="4" y="4" width="16" height="16" rx="2"/>',
    reverse: '<path d="m8 3-4 4 4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/>',
    split:
      '<path d="M12 2v20"/><path d="M8 12H3"/><path d="m6 9-3 3 3 3"/><path d="M16 12h5"/><path d="m18 9 3 3-3 3"/>',
    target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',

    // BipaDipa: a little flipbook — stacked pages fading back like onion skins,
    // and a ball flying across the front page with a dotted motion trail.
    logo:
      '<path d="M8 5V4.5A2.5 2.5 0 0 1 10.5 2h9A2.5 2.5 0 0 1 22 4.5v9a2.5 2.5 0 0 1-2.5 2.5H19" opacity=".35"/>' +
      '<path d="M5 8V7.5A2.5 2.5 0 0 1 7.5 5h9A2.5 2.5 0 0 1 19 7.5v9a2.5 2.5 0 0 1-2.5 2.5H16" opacity=".65"/>' +
      '<rect x="2" y="8" width="14" height="14" rx="2.5"/>' +
      `<circle cx="11.5" cy="13" r="2.2"${F}/>` +
      '<path d="M5 19.5c.4-2 1.2-3.6 2.4-4.8" stroke-dasharray="0 2.4"/>',
  };

  const open =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';

  const icons = {};
  for (const name of Object.keys(body)) icons[name] = open + body[name] + '</svg>';
  return Object.freeze(icons);
})();
