// Minimal EXIF reader for JPEG photos — GPS position and capture time only.
// Zero dependencies. Reads what the camera (or the crew's stamping app) wrote
// into the file; it never trusts a location or time sent separately by the uploader.

export interface PhotoStamp {
  lat: number | null;
  lon: number | null;
  capturedAt: string | null;      // ISO 8601 UTC when known
  timeBasis: 'gps_utc' | 'camera_with_offset' | 'camera_local_unknown_offset' | null;
  make: string | null;
  model: string | null;
}

const EMPTY: PhotoStamp = { lat: null, lon: null, capturedAt: null, timeBasis: null, make: null, model: null };

export function readPhotoStamp(buf: Buffer): PhotoStamp {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return { ...EMPTY };
  let off = 2;
  while (off + 4 <= buf.length) {
    if (buf[off] !== 0xff) break;
    const marker = buf[off + 1];
    if (marker === 0xda || marker === 0xd9) break; // start of scan / end of image
    const len = buf.readUInt16BE(off + 2);
    if (marker === 0xe1 && buf.toString('latin1', off + 4, off + 10) === 'Exif\0\0') {
      try { return parseTiff(buf.subarray(off + 10, off + 2 + len)); } catch { return { ...EMPTY }; }
    }
    off += 2 + len;
  }
  return { ...EMPTY };
}

function parseTiff(t: Buffer): PhotoStamp {
  const le = t.toString('latin1', 0, 2) === 'II';
  const u16 = (o: number) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
  const u32 = (o: number) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
  if (u16(2) !== 42) return { ...EMPTY };
  const SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

  function ifd(at: number): Map<number, { type: number; count: number; valueAt: number }> {
    const m = new Map();
    if (at <= 0 || at + 2 > t.length) return m;
    const n = u16(at);
    for (let i = 0; i < n; i++) {
      const e = at + 2 + i * 12;
      if (e + 12 > t.length) break;
      const type = u16(e + 2), count = u32(e + 4);
      const size = (SIZES[type] ?? 1) * count;
      m.set(u16(e), { type, count, valueAt: size <= 4 ? e + 8 : u32(e + 8) });
    }
    return m;
  }
  const ascii = (v?: { count: number; valueAt: number }) => (v ? t.toString('latin1', v.valueAt, v.valueAt + v.count).replace(/\0.*$/s, '').trim() : null);
  const rationals = (v?: { count: number; valueAt: number }) => {
    if (!v) return null;
    const out: number[] = [];
    for (let i = 0; i < v.count; i++) { const d = u32(v.valueAt + i * 8 + 4); out.push(d ? u32(v.valueAt + i * 8) / d : 0); }
    return out;
  };

  const ifd0 = ifd(u32(4));
  const exif = ifd0.has(0x8769) ? ifd(u32(ifd0.get(0x8769)!.valueAt)) : new Map();
  const gps = ifd0.has(0x8825) ? ifd(u32(ifd0.get(0x8825)!.valueAt)) : new Map();

  let lat: number | null = null, lon: number | null = null;
  const la = rationals(gps.get(0x0002)), lo = rationals(gps.get(0x0004));
  if (la && lo && la.length === 3 && lo.length === 3) {
    lat = (la[0] + la[1] / 60 + la[2] / 3600) * (ascii(gps.get(0x0001)) === 'S' ? -1 : 1);
    lon = (lo[0] + lo[1] / 60 + lo[2] / 3600) * (ascii(gps.get(0x0003)) === 'W' ? -1 : 1);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) { lat = null; lon = null; }
  }

  let capturedAt: string | null = null, timeBasis: PhotoStamp['timeBasis'] = null;
  const gDate = ascii(gps.get(0x001d)), gTime = rationals(gps.get(0x0007));
  if (gDate && gTime && /^\d{4}:\d{2}:\d{2}$/.test(gDate)) {
    const [h, m, s] = gTime;
    const d = new Date(`${gDate.replace(/:/g, '-')}T${pad(h)}:${pad(m)}:${pad(Math.floor(s))}Z`);
    if (!isNaN(d.getTime())) { capturedAt = d.toISOString(); timeBasis = 'gps_utc'; }
  }
  if (!capturedAt) {
    const dto = ascii(exif.get(0x9003)), offs = ascii(exif.get(0x9011));
    if (dto && /^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/.test(dto)) {
      const local = dto.replace(/^(\d{4}):(\d{2}):(\d{2}) /, '$1-$2-$3T');
      if (offs && /^[+-]\d{2}:\d{2}$/.test(offs)) {
        const d = new Date(local + offs);
        if (!isNaN(d.getTime())) { capturedAt = d.toISOString(); timeBasis = 'camera_with_offset'; }
      } else {
        const d = new Date(local + 'Z');
        if (!isNaN(d.getTime())) { capturedAt = d.toISOString(); timeBasis = 'camera_local_unknown_offset'; }
      }
    }
  }
  return { lat, lon, capturedAt, timeBasis, make: ascii(ifd0.get(0x010f)), model: ascii(ifd0.get(0x0110)) };
}

const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');

export function distanceMeters(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
