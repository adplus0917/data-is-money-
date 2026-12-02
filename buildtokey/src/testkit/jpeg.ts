// Builds a tiny JPEG with an EXIF block (GPS + capture time), the way a phone or
// a crew stamping app writes it. Test helper only.

export function jpegWithExif(o: { lat?: number; lon?: number; gpsUtc?: string; dateTimeOriginal?: string; offset?: string; bigEndian?: boolean; salt?: string }): Buffer {
  const le = !o.bigEndian;
  const parts: Buffer[] = [];
  let size = 8; // TIFF header
  const header = Buffer.alloc(8);
  if (le) header.write('II', 0, 'latin1'); else header.write('MM', 0, 'latin1');
  const w16 = (b: Buffer, v: number, at: number) => (le ? b.writeUInt16LE(v, at) : b.writeUInt16BE(v, at));
  const w32 = (b: Buffer, v: number, at: number) => (le ? b.writeUInt32LE(v >>> 0, at) : b.writeUInt32BE(v >>> 0, at));
  w16(header, 42, 2); w32(header, 8, 4);

  type Entry = { tag: number; type: number; count: number; data: Buffer };
  const ascii = (s: string) => Buffer.from(s + '\0', 'latin1');
  const rat = (vals: number[]) => { const b = Buffer.alloc(vals.length * 8); vals.forEach((v, i) => { const den = 10000; w32(b, Math.round(v * den), i * 8); w32(b, den, i * 8 + 4); }); return b; };
  const dms = (deg: number) => { const a = Math.abs(deg); const d = Math.floor(a); const mF = (a - d) * 60; const m = Math.floor(mF); const s = (mF - m) * 60; return [d, m, s]; };

  // Layout: IFD0 at 8, then ExifIFD, then GPS IFD, then data area.
  const gpsEntries: Entry[] = [];
  if (o.lat !== undefined && o.lon !== undefined) {
    gpsEntries.push({ tag: 0x0001, type: 2, count: 2, data: ascii(o.lat >= 0 ? 'N' : 'S') });
    gpsEntries.push({ tag: 0x0002, type: 5, count: 3, data: rat(dms(o.lat)) });
    gpsEntries.push({ tag: 0x0003, type: 2, count: 2, data: ascii(o.lon >= 0 ? 'E' : 'W') });
    gpsEntries.push({ tag: 0x0004, type: 5, count: 3, data: rat(dms(o.lon)) });
  }
  if (o.gpsUtc) {
    const d = new Date(o.gpsUtc);
    gpsEntries.push({ tag: 0x0007, type: 5, count: 3, data: rat([d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()]) });
    const ds = `${d.getUTCFullYear()}:${String(d.getUTCMonth() + 1).padStart(2, '0')}:${String(d.getUTCDate()).padStart(2, '0')}`;
    gpsEntries.push({ tag: 0x001d, type: 2, count: ds.length + 1, data: ascii(ds) });
  }
  const exifEntries: Entry[] = [];
  if (o.dateTimeOriginal) exifEntries.push({ tag: 0x9003, type: 2, count: 20, data: ascii(o.dateTimeOriginal) });
  if (o.offset) exifEntries.push({ tag: 0x9011, type: 2, count: o.offset.length + 1, data: ascii(o.offset) });
  const ifd0Entries: Entry[] = [{ tag: 0x010f, type: 2, count: 9, data: ascii('TestCam ') }];

  const ifdSize = (n: number) => 2 + n * 12 + 4;
  const ifd0At = 8;
  const hasExif = exifEntries.length > 0, hasGps = gpsEntries.length > 0;
  const ifd0Count = ifd0Entries.length + (hasExif ? 1 : 0) + (hasGps ? 1 : 0);
  const exifAt = ifd0At + ifdSize(ifd0Count);
  const gpsAt = exifAt + (hasExif ? ifdSize(exifEntries.length) : 0);
  let dataAt = gpsAt + (hasGps ? ifdSize(gpsEntries.length) : 0);
  const data: Buffer[] = [];

  const writeIfd = (entries: Entry[], extra: Array<{ tag: number; ptr: number }>) => {
    const all = [...entries.map((e) => ({ ...e })), ...extra.map((x) => ({ tag: x.tag, type: 4, count: 1, data: (() => { const b = Buffer.alloc(4); w32(b, x.ptr, 0); return b; })() }))].sort((a, b) => a.tag - b.tag);
    const b = Buffer.alloc(ifdSize(all.length));
    w16(b, all.length, 0);
    all.forEach((e, i) => {
      const at = 2 + i * 12;
      w16(b, e.tag, at); w16(b, e.type, at + 2); w32(b, e.count, at + 4);
      if (e.data.length <= 4) e.data.copy(b, at + 8);
      else { w32(b, dataAt, at + 8); data.push(e.data); dataAt += e.data.length; }
    });
    return b;
  };
  parts.push(header);
  parts.push(writeIfd(ifd0Entries, [...(hasExif ? [{ tag: 0x8769, ptr: exifAt }] : []), ...(hasGps ? [{ tag: 0x8825, ptr: gpsAt }] : [])]));
  if (hasExif) parts.push(writeIfd(exifEntries, []));
  if (hasGps) parts.push(writeIfd(gpsEntries, []));
  const tiff = Buffer.concat([...parts, ...data]);
  void size;
  const app1Body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.alloc(4); app1[0] = 0xff; app1[1] = 0xe1; app1.writeUInt16BE(app1Body.length + 2, 2);
  const salt = Buffer.from(o.salt ?? '', 'latin1');
  // SOI, APP1, a COM segment (makes files unique per test), EOI
  const com = Buffer.alloc(4); com[0] = 0xff; com[1] = 0xfe; com.writeUInt16BE(salt.length + 2, 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, app1Body, com, salt, Buffer.from([0xff, 0xd9])]);
}
