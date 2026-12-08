'use strict';

/*
 * zip.js - minimal ZIP writer/reader (no dependencies, classic script).
 *
 *   const zw = new ZipKit.Writer();
 *   await zw.add('folder/name.png', data, { compress: false }); // Blob | ArrayBuffer | TypedArray/DataView | string (UTF-8)
 *   const blob = await zw.finish();                               // Blob 'application/zip'
 *
 *   const zr = await ZipKit.Reader.open(blobOrArrayBuffer);       // also accepts a Uint8Array
 *   zr.list();                    // entry names, in archive order
 *   zr.has(name);                 // boolean
 *   await zr.read(name, 'arraybuffer' | 'text' | 'blob' | 'uint8array');
 *
 *   ZipKit.crc32(bytesOrString)   // CRC-32 as an unsigned number
 *
 * Writer: UTF-8 names (flag bit 11), CRC-32, DOS timestamp = now. compress:true uses
 * CompressionStream('deflate-raw') (method 8) when available and when it actually shrinks the
 * data; otherwise the entry is stored (method 0). No ZIP64: entries/archive must stay < 4 GiB.
 * Reader: methods 0 (store) and 8 (deflate, via DecompressionStream). Sizes and CRCs are checked.
 */
const ZipKit = (function () {
  const SIG_LOCAL = 0x04034b50;
  const SIG_CENTRAL = 0x02014b50;
  const SIG_EOCD = 0x06054b50;
  const FLAG_UTF8 = 0x0800;
  const MAX_U32 = 0xffffffff;

  const utf8Encoder = new TextEncoder();
  const utf8Decoder = new TextDecoder('utf-8');

  // ---- CRC-32 (IEEE, reflected polynomial 0xEDB88320) ----
  const CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[n] = c >>> 0;
  }

  function crc32(data) {
    const u8 = typeof data === 'string' ? utf8Encoder.encode(data) : viewBytes(data);
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  // ---- byte helpers ----

  // ArrayBuffer / TypedArray / DataView -> Uint8Array view (no copy).
  function viewBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    throw new TypeError('ZipKit: expected a Blob, ArrayBuffer, typed array or string');
  }

  const isBlob = (x) => typeof Blob !== 'undefined' && x instanceof Blob;

  async function toBytes(data) {
    if (typeof data === 'string') return utf8Encoder.encode(data);
    if (isBlob(data)) return new Uint8Array(await data.arrayBuffer());
    return viewBytes(data);
  }

  // Run bytes through a (De)CompressionStream and collect the output.
  async function pipeBytes(u8, transform) {
    const reader = new Blob([u8]).stream().pipeThrough(transform).getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    const out = new Uint8Array(total);
    let pos = 0;
    for (const c of chunks) { out.set(c, pos); pos += c.length; }
    return out;
  }

  function dosDateTime(d) {
    const year = Math.min(2107, Math.max(1980, d.getFullYear()));
    return {
      date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    };
  }

  // ------------------------------------------------------------------
  // Writer
  // ------------------------------------------------------------------
  class Writer {
    constructor() {
      this._parts = [];          // one Blob per entry (local header + data)
      this._entries = [];        // info for the central directory
      this._names = new Set();
      this._offset = 0;          // bytes written so far
      this._queue = Promise.resolve(); // adds run one at a time, in call order
      this._finish = null;
    }

    /** Add a file. Resolves when the entry has been written. Names use '/' separators. */
    add(name, data, options) {
      if (this._finish) return Promise.reject(new Error('ZipKit.Writer.add: finish() was already called'));
      const job = this._queue.then(() => this._add(name, data, options || {}));
      this._queue = job.catch(() => {}); // a failed add doesn't block later ones
      return job;
    }

    /** Write the central directory; resolves to the zip as a Blob. */
    finish() {
      if (!this._finish) this._finish = this._queue.then(() => this._build());
      return this._finish;
    }

    async _add(name, data, opts) {
      if (typeof name !== 'string') throw new TypeError('ZipKit.Writer.add: name must be a string');
      name = name.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!name) throw new Error('ZipKit.Writer.add: name must not be empty');
      if (this._names.has(name)) throw new Error(`ZipKit.Writer.add: duplicate entry "${name}"`);

      const raw = await toBytes(data);
      const crc = crc32(raw);
      let method = 0;
      let body = raw;
      if (opts.compress && raw.length > 0 && typeof CompressionStream === 'function') {
        try {
          const z = await pipeBytes(raw, new CompressionStream('deflate-raw'));
          if (z.length < raw.length) { method = 8; body = z; }
        } catch (e) {
          // deflate-raw unsupported: fall back to storing
        }
      }

      const nameBytes = utf8Encoder.encode(name);
      if (nameBytes.length > 0xffff) throw new Error('ZipKit.Writer.add: name is too long');
      if (raw.length > MAX_U32 || this._offset + 30 + nameBytes.length + body.length > MAX_U32) {
        throw new Error('ZipKit.Writer.add: archive would exceed 4 GiB (ZIP64 is not supported)');
      }
      if (this._entries.length >= 0xffff) throw new Error('ZipKit.Writer.add: too many entries (max 65535)');

      const { date, time } = dosDateTime(new Date());
      const hdr = new Uint8Array(30 + nameBytes.length);
      const v = new DataView(hdr.buffer);
      v.setUint32(0, SIG_LOCAL, true);
      v.setUint16(4, 20, true);              // version needed (2.0)
      v.setUint16(6, FLAG_UTF8, true);       // flags
      v.setUint16(8, method, true);
      v.setUint16(10, time, true);
      v.setUint16(12, date, true);
      v.setUint32(14, crc, true);
      v.setUint32(18, body.length, true);    // compressed size
      v.setUint32(22, raw.length, true);     // uncompressed size
      v.setUint16(26, nameBytes.length, true);
      v.setUint16(28, 0, true);              // extra field length
      hdr.set(nameBytes, 30);

      this._parts.push(new Blob([hdr, body])); // Blob copies, so callers may reuse their buffers
      this._entries.push({
        nameBytes, method, time, date, crc,
        csize: body.length, usize: raw.length,
        offset: this._offset,
        isDir: name.endsWith('/'),
      });
      this._names.add(name);
      this._offset += hdr.length + body.length;
    }

    _build() {
      let cdSize = 0;
      for (const e of this._entries) cdSize += 46 + e.nameBytes.length;
      if (this._offset + cdSize + 22 > MAX_U32) {
        throw new Error('ZipKit.Writer.finish: archive would exceed 4 GiB (ZIP64 is not supported)');
      }
      const out = new Uint8Array(cdSize + 22);
      const v = new DataView(out.buffer);
      let p = 0;
      for (const e of this._entries) {
        v.setUint32(p, SIG_CENTRAL, true);
        v.setUint16(p + 4, 20, true);          // version made by (MS-DOS, 2.0)
        v.setUint16(p + 6, 20, true);          // version needed
        v.setUint16(p + 8, FLAG_UTF8, true);
        v.setUint16(p + 10, e.method, true);
        v.setUint16(p + 12, e.time, true);
        v.setUint16(p + 14, e.date, true);
        v.setUint32(p + 16, e.crc, true);
        v.setUint32(p + 20, e.csize, true);
        v.setUint32(p + 24, e.usize, true);
        v.setUint16(p + 28, e.nameBytes.length, true);
        v.setUint16(p + 30, 0, true);          // extra length
        v.setUint16(p + 32, 0, true);          // comment length
        v.setUint16(p + 34, 0, true);          // disk number
        v.setUint16(p + 36, 0, true);          // internal attributes
        v.setUint32(p + 38, e.isDir ? 0x10 : 0, true); // external attributes (DOS dir bit)
        v.setUint32(p + 42, e.offset, true);   // local header offset
        out.set(e.nameBytes, p + 46);
        p += 46 + e.nameBytes.length;
      }
      // End of central directory
      v.setUint32(p, SIG_EOCD, true);
      v.setUint16(p + 4, 0, true);             // this disk
      v.setUint16(p + 6, 0, true);             // disk with central directory
      v.setUint16(p + 8, this._entries.length, true);
      v.setUint16(p + 10, this._entries.length, true);
      v.setUint32(p + 12, cdSize, true);
      v.setUint32(p + 16, this._offset, true); // central directory offset
      v.setUint16(p + 20, 0, true);            // comment length

      const blob = new Blob(this._parts.concat([out]), { type: 'application/zip' });
      this._parts = [];
      return blob;
    }
  }

  // ------------------------------------------------------------------
  // Reader
  // ------------------------------------------------------------------
  const READ_TYPES = ['arraybuffer', 'text', 'blob', 'uint8array'];

  class Reader {
    constructor(bytes) {
      this._bytes = bytes;
      this._view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      this._entries = new Map(); // name -> entry info
      this._order = [];
      this._parse();
    }

    /** Open a zip from a Blob, ArrayBuffer or Uint8Array. */
    static async open(src) {
      let bytes;
      if (isBlob(src)) bytes = new Uint8Array(await src.arrayBuffer());
      else if (src instanceof ArrayBuffer || ArrayBuffer.isView(src)) bytes = viewBytes(src);
      else throw new TypeError('ZipKit.Reader.open: expected a Blob, ArrayBuffer or Uint8Array');
      return new Reader(bytes);
    }

    list() { return this._order.slice(); }

    has(name) { return this._entries.has(name); }

    async read(name, type) {
      type = type || 'arraybuffer';
      if (!READ_TYPES.includes(type)) {
        throw new TypeError(`ZipKit.Reader.read: unknown type "${type}" (use ${READ_TYPES.join(', ')})`);
      }
      const e = this._entries.get(name);
      if (!e) throw new Error(`ZipKit.Reader.read: no entry named "${name}"`);
      if (e.flags & 1) throw new Error(`ZipKit.Reader.read: "${name}" is encrypted (not supported)`);

      const b = this._bytes, v = this._view;
      const lh = e.offset;
      if (lh + 30 > b.length || v.getUint32(lh, true) !== SIG_LOCAL) {
        throw new Error(`ZipKit.Reader.read: corrupt local header for "${name}"`);
      }
      const start = lh + 30 + v.getUint16(lh + 26, true) + v.getUint16(lh + 28, true);
      const end = start + e.csize;
      if (end > b.length) throw new Error(`ZipKit.Reader.read: data for "${name}" runs past the end of the file`);
      const comp = b.subarray(start, end);

      let out;
      if (e.method === 0) {
        out = comp.slice(); // copy, so callers can't modify the archive
      } else if (e.method === 8) {
        if (typeof DecompressionStream !== 'function') {
          throw new Error(`ZipKit.Reader.read: cannot inflate "${name}" (DecompressionStream is not available)`);
        }
        try {
          out = await pipeBytes(comp, new DecompressionStream('deflate-raw'));
        } catch (err) {
          throw new Error(`ZipKit.Reader.read: failed to inflate "${name}": ${err && err.message}`);
        }
      } else {
        throw new Error(`ZipKit.Reader.read: "${name}" uses unsupported compression method ${e.method} (only 0 = store and 8 = deflate are supported)`);
      }
      if (out.length !== e.usize) {
        throw new Error(`ZipKit.Reader.read: size mismatch for "${name}" (got ${out.length}, expected ${e.usize})`);
      }
      if (crc32(out) !== e.crc) throw new Error(`ZipKit.Reader.read: CRC-32 mismatch for "${name}" (corrupt data)`);

      switch (type) {
        case 'uint8array': return out;
        case 'text': return utf8Decoder.decode(out);
        case 'blob': return new Blob([out]);
        default: // 'arraybuffer'
          return out.byteOffset === 0 && out.byteLength === out.buffer.byteLength ? out.buffer : out.slice().buffer;
      }
    }

    // Find the end-of-central-directory record, then read every central directory entry.
    _parse() {
      const b = this._bytes, v = this._view, len = b.length;
      if (len < 22) throw new Error('ZipKit.Reader: not a zip file (too small)');

      let eocd = -1;
      const stop = Math.max(0, len - 22 - 0xffff); // EOCD comment is at most 65535 bytes
      for (let p = len - 22; p >= stop; p--) {
        if (v.getUint32(p, true) === SIG_EOCD && p + 22 + v.getUint16(p + 20, true) <= len) {
          eocd = p;
          break;
        }
      }
      if (eocd < 0) throw new Error('ZipKit.Reader: not a zip file (end of central directory not found)');

      const disk = v.getUint16(eocd + 4, true);
      const cdDisk = v.getUint16(eocd + 6, true);
      const diskEntries = v.getUint16(eocd + 8, true);
      const total = v.getUint16(eocd + 10, true);
      const cdSize = v.getUint32(eocd + 12, true);
      const cdOffset = v.getUint32(eocd + 16, true);
      if (total === 0xffff || cdSize === MAX_U32 || cdOffset === MAX_U32) {
        throw new Error('ZipKit.Reader: ZIP64 archives are not supported');
      }
      if (disk !== 0 || cdDisk !== 0 || diskEntries !== total) {
        throw new Error('ZipKit.Reader: multi-disk (split) archives are not supported');
      }
      if (cdOffset + cdSize > eocd) throw new Error('ZipKit.Reader: corrupt zip (central directory out of range)');

      let p = cdOffset;
      for (let i = 0; i < total; i++) {
        if (p + 46 > eocd || v.getUint32(p, true) !== SIG_CENTRAL) {
          throw new Error(`ZipKit.Reader: corrupt central directory (entry ${i})`);
        }
        const flags = v.getUint16(p + 8, true);
        const method = v.getUint16(p + 10, true);
        const crc = v.getUint32(p + 16, true);
        const csize = v.getUint32(p + 20, true);
        const usize = v.getUint32(p + 24, true);
        const nameLen = v.getUint16(p + 28, true);
        const extraLen = v.getUint16(p + 30, true);
        const commentLen = v.getUint16(p + 32, true);
        const offset = v.getUint32(p + 42, true);
        const next = p + 46 + nameLen + extraLen + commentLen;
        if (next > eocd) throw new Error(`ZipKit.Reader: corrupt central directory (entry ${i})`);
        if (csize === MAX_U32 || usize === MAX_U32 || offset === MAX_U32) {
          throw new Error('ZipKit.Reader: ZIP64 archives are not supported');
        }
        // Names are decoded as UTF-8 (exact for flag bit 11, and for plain ASCII names).
        const name = utf8Decoder.decode(b.subarray(p + 46, p + 46 + nameLen));
        if (!this._entries.has(name)) this._order.push(name);
        this._entries.set(name, { flags, method, crc, csize, usize, offset });
        p = next;
      }
    }
  }

  return { Writer, Reader, crc32 };
})();
