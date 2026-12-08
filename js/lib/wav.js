'use strict';

/*
 * wav.js - encode an AudioBuffer as a 16-bit PCM WAV file (classic script, no dependencies).
 *
 *   const arrayBuffer = encodeWAV(audioBuffer);
 *   const blob = new Blob([arrayBuffer], { type: 'audio/wav' });
 *
 * Accepts a real AudioBuffer or any object with
 * { numberOfChannels, sampleRate, length, getChannelData(i) -> Float32Array }.
 * All channels are interleaved; samples are clamped to [-1, 1].
 */
function encodeWAV(audioBuffer) {
  const buf = audioBuffer;
  if (!buf || typeof buf.getChannelData !== 'function') {
    throw new TypeError('encodeWAV: expected an AudioBuffer');
  }
  const channels = buf.numberOfChannels;
  const sampleRate = Math.round(buf.sampleRate);
  const frames = buf.length;
  if (!Number.isInteger(channels) || channels < 1 || channels > 0xffff) {
    throw new RangeError(`encodeWAV: bad numberOfChannels (${channels})`);
  }
  if (!(sampleRate > 0)) throw new RangeError(`encodeWAV: bad sampleRate (${buf.sampleRate})`);
  if (!Number.isInteger(frames) || frames < 0) throw new RangeError(`encodeWAV: bad length (${frames})`);

  const blockAlign = channels * 2;          // bytes per sample frame
  const dataSize = frames * blockAlign;
  if (36 + dataSize > 0xffffffff) throw new RangeError('encodeWAV: audio is too long for a WAV file (4 GiB limit)');

  const out = new ArrayBuffer(44 + dataSize);
  const v = new DataView(out);
  const ascii = (pos, s) => {
    for (let i = 0; i < s.length; i++) v.setUint8(pos + i, s.charCodeAt(i));
  };

  // RIFF header
  ascii(0, 'RIFF');
  v.setUint32(4, 36 + dataSize, true);      // file size minus 8
  ascii(8, 'WAVE');
  // fmt chunk
  ascii(12, 'fmt ');
  v.setUint32(16, 16, true);                // chunk size
  v.setUint16(20, 1, true);                 // format: PCM
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * blockAlign, true); // byte rate
  v.setUint16(32, blockAlign, true);
  v.setUint16(34, 16, true);                // bits per sample
  // data chunk
  ascii(36, 'data');
  v.setUint32(40, dataSize, true);

  // Interleave channels: frame 0 [ch0, ch1, ...], frame 1 [...], ...
  const data = [];
  for (let c = 0; c < channels; c++) {
    const ch = buf.getChannelData(c);
    if (!ch || ch.length < frames) throw new RangeError(`encodeWAV: channel ${c} has fewer than ${frames} samples`);
    data.push(ch);
  }
  let pos = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      let s = data[c][i];
      if (!(s === s)) s = 0;                // NaN -> silence
      s = s < -1 ? -1 : s > 1 ? 1 : s;
      v.setInt16(pos, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
      pos += 2;
    }
  }
  return out;
}
