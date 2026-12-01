/**
 * ndef — NFC Forum Type 2 tag NDEF, the part a sketch reads and writes.
 *
 * A Type 2 tag keeps its NDEF message inside a TLV in the user area (pages 4
 * and up for NTAG21x): `03 <len> <message> FE`. `<len>` is one byte below 255
 * and `FF hi lo` from 255. This module builds and reads that TLV and the
 * records inside it. It does not touch the air.
 */

export interface NdefRecord {
  /** Type Name Format: 1 well known, 2 MIME, 3 absolute URI, 4 external. */
  tnf: number;
  type: Uint8Array;
  id?: Uint8Array;
  payload: Uint8Array;
}

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

/** URI identifier codes (NFC Forum URI RTD, table 3). */
export const URI_PREFIXES = [
  '',
  'http://www.',
  'https://www.',
  'http://',
  'https://',
  'tel:',
  'mailto:',
  'ftp://anonymous:anonymous@',
  'ftp://ftp.',
  'ftps://',
  'sftp://',
  'smb://',
  'nfs://',
  'ftp://',
  'dav://',
  'news:',
  'telnet://',
  'imap:',
  'rtsp://',
  'urn:',
  'pop:',
  'sip:',
  'sips:',
  'tftp:',
  'btspp://',
  'btl2cap://',
  'btgoep://',
  'tcpobex://',
  'irdaobex://',
  'file://',
  'urn:epc:id:',
  'urn:epc:tag:',
  'urn:epc:pat:',
  'urn:epc:raw:',
  'urn:epc:',
  'urn:nfc:',
];

export function textRecord(text: string, lang = 'en'): NdefRecord {
  const l = enc.encode(lang);
  const t = enc.encode(text);
  const payload = new Uint8Array(1 + l.length + t.length);
  payload[0] = l.length & 0x3f; // UTF-8, language length
  payload.set(l, 1);
  payload.set(t, 1 + l.length);
  return { tnf: 1, type: enc.encode('T'), payload };
}

export function uriRecord(uri: string): NdefRecord {
  let code = 0;
  let rest = uri;
  // Longest matching prefix wins, as the spec's own examples do.
  for (let i = 1; i < URI_PREFIXES.length; i++) {
    const p = URI_PREFIXES[i];
    if (uri.startsWith(p) && p.length > URI_PREFIXES[code].length) code = i;
  }
  rest = uri.slice(URI_PREFIXES[code].length);
  const r = enc.encode(rest);
  const payload = new Uint8Array(1 + r.length);
  payload[0] = code;
  payload.set(r, 1);
  return { tnf: 1, type: enc.encode('U'), payload };
}

export function mimeRecord(mime: string, data: Uint8Array): NdefRecord {
  return { tnf: 2, type: enc.encode(mime), payload: data };
}

/** Encode records as an NDEF message. */
export function encodeMessage(records: NdefRecord[]): Uint8Array {
  const parts: number[] = [];
  records.forEach((r, i) => {
    const sr = r.payload.length < 256;
    const il = !!r.id && r.id.length > 0;
    let flags = r.tnf & 0x07;
    if (i === 0) flags |= 0x80; // MB
    if (i === records.length - 1) flags |= 0x40; // ME
    if (sr) flags |= 0x10;
    if (il) flags |= 0x08;
    parts.push(flags, r.type.length);
    if (sr) parts.push(r.payload.length);
    else {
      const n = r.payload.length;
      parts.push((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
    }
    if (il) parts.push(r.id!.length);
    parts.push(...r.type);
    if (il) parts.push(...r.id!);
    for (let k = 0; k < r.payload.length; k++) parts.push(r.payload[k]);
  });
  return Uint8Array.from(parts);
}

/** Decode an NDEF message. Returns null when it is not well formed. */
export function decodeMessage(buf: Uint8Array): NdefRecord[] | null {
  const out: NdefRecord[] = [];
  let p = 0;
  let sawEnd = false;
  while (p < buf.length && !sawEnd) {
    const flags = buf[p++];
    if (out.length === 0 && !(flags & 0x80)) return null;
    const sr = !!(flags & 0x10);
    const il = !!(flags & 0x08);
    const tnf = flags & 0x07;
    if (p >= buf.length) return null;
    const tl = buf[p++];
    let pl: number;
    if (sr) {
      if (p >= buf.length) return null;
      pl = buf[p++];
    } else {
      if (p + 4 > buf.length) return null;
      pl = ((buf[p] << 24) | (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3]) >>> 0;
      p += 4;
    }
    let il_len = 0;
    if (il) {
      if (p >= buf.length) return null;
      il_len = buf[p++];
    }
    if (p + tl + il_len + pl > buf.length) return null;
    const type = buf.slice(p, p + tl);
    p += tl;
    const id = il ? buf.slice(p, p + il_len) : undefined;
    p += il_len;
    const payload = buf.slice(p, p + pl);
    p += pl;
    out.push({ tnf, type, id, payload });
    if (flags & 0x40) sawEnd = true;
  }
  return sawEnd ? out : null;
}

/** Wrap a message into the Type 2 TLV: `03 len msg FE`. */
export function wrapTlv(message: Uint8Array): Uint8Array {
  const n = message.length;
  const head = n < 255 ? [0x03, n] : [0x03, 0xff, (n >> 8) & 0xff, n & 0xff];
  const out = new Uint8Array(head.length + n + 1);
  out.set(head, 0);
  out.set(message, head.length);
  out[out.length - 1] = 0xfe;
  return out;
}

/**
 * Find the NDEF message in a tag's user area (the bytes from page 4 on).
 * Skips NULL (00) and Lock/Memory control TLVs (01, 02); stops at the
 * terminator (FE). Returns null when there is no NDEF TLV.
 */
export function findNdefMessage(user: Uint8Array): Uint8Array | null {
  let p = 0;
  while (p < user.length) {
    const t = user[p++];
    if (t === 0x00) continue;
    if (t === 0xfe) return null;
    let len: number;
    if (p >= user.length) return null;
    if (user[p] === 0xff) {
      if (p + 2 >= user.length) return null;
      len = (user[p + 1] << 8) | user[p + 2];
      p += 3;
    } else {
      len = user[p++];
    }
    if (t === 0x03) {
      if (p + len > user.length) return null;
      return user.slice(p, p + len);
    }
    p += len;
  }
  return null;
}

/** Read the records from a tag's user area, or null if there are none. */
export function readNdef(user: Uint8Array): NdefRecord[] | null {
  const msg = findNdefMessage(user);
  if (!msg) return null;
  if (msg.length === 0) return [];
  return decodeMessage(msg);
}

/** Text of a well-known Text record, or the URI of a URI record. */
export function recordText(r: NdefRecord): string | null {
  if (r.tnf !== 1) return null;
  const type = dec.decode(r.type);
  if (type === 'T' && r.payload.length >= 1) {
    const langLen = r.payload[0] & 0x3f;
    return dec.decode(r.payload.slice(1 + langLen));
  }
  if (type === 'U' && r.payload.length >= 1) {
    return (URI_PREFIXES[r.payload[0]] ?? '') + dec.decode(r.payload.slice(1));
  }
  return null;
}
