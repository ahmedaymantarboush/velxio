/**
 * iso14443a.ts — the frame arithmetic of ISO/IEC 14443-3 Type A.
 *
 * Everything on the NFC air that is not a byte of payload is here: the CRC_A
 * that closes most frames, the BCC that closes an anticollision frame, and
 * the frame bytes of the commands an initiator sends before a target is
 * selected. Two parts (the PN532 and, next, the NTAG215) compute these, and
 * they have to compute them identically or the reader calls a good tag mute.
 *
 * CRC_A is ISO/IEC 14443-3 Annex B: the CRC-16 of 0x8408 reflected, seeded
 * with 0x6363, complemented at the end, and put on the wire low byte first.
 * It is not CRC-16/CCITT of the serial world (0x1021, seed 0xFFFF), which is
 * the mistake that makes a tag answer with a checksum error and nothing else.
 *
 * The short frames are the ones that have no CRC and no checksum: REQA and
 * WUPA are seven bits on the wire, and the anticollision frame ends with a
 * BCC instead, an exclusive-or of the four bytes before it.
 */

/** The cascade tag of ISO/IEC 14443-3 §6.4.4: a UID longer than four bytes. */
export const CASCADE_TAG = 0x88;

/** REQA (7 bits): "any tag in the field, answer with your ATQA". */
export const REQA = 0x26;
/** WUPA (7 bits): REQA that also wakes a HALTed tag. */
export const WUPA = 0x52;
/** HLTA: the frame that puts a selected tag back to sleep until the field cycles. */
export const HLTA = Uint8Array.of(0x50, 0x00);
/** SEL at cascade level 1 (UID bytes 1-3, or the cascade tag and 1-3). */
export const SEL_CL1 = 0x93;
/** SEL at cascade level 2 (UID bytes 4-7 of a seven-byte UID). */
export const SEL_CL2 = 0x95;
/** NVB of an anticollision frame: four bytes are still to be resolved. */
export const NVB_ANTICOLLISION = 0x20;
/** NVB of a SELECT frame: four bytes follow, complete. */
export const NVB_SELECT = 0x70;

/**
 * CRC_A of a byte sequence, as a 16-bit number. Feed it the frame without its
 * two CRC bytes; `withCrcA` puts them on in the order the wire carries them.
 */
export function crcA(bytes: ArrayLike<number>): number {
  let crc = 0x6363;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] & 0xff;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
    }
  }
  // CRC_A is NOT complemented (CRC_B is). Check vectors: 30 00 -> 02 A8, 50 00 -> 57 CD.
  return crc & 0xffff;
}

/** The frame with its CRC_A appended, low byte first. */
export function withCrcA(bytes: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(bytes.length + 2);
  out.set(Array.from(bytes as ArrayLike<number>), 0);
  const crc = crcA(bytes);
  out[bytes.length] = crc & 0xff;
  out[bytes.length + 1] = (crc >> 8) & 0xff;
  return out;
}

/** Whether the last two bytes of `frame` are the CRC_A of the bytes before them. */
export function crcAOk(frame: ArrayLike<number>): boolean {
  if (frame.length < 2) return false;
  const body = Array.prototype.slice.call(frame, 0, frame.length - 2) as number[];
  const want = crcA(body);
  return (frame[frame.length - 2] & 0xff) === (want & 0xff)
    && (frame[frame.length - 1] & 0xff) === ((want >> 8) & 0xff);
}

/** The BCC that closes an anticollision frame: an exclusive-or of its four bytes. */
export function bcc(bytes: ArrayLike<number>): number {
  let out = 0;
  for (let i = 0; i < bytes.length; i++) out ^= bytes[i] & 0xff;
  return out & 0xff;
}

/** The frame bytes of a SELECT at one cascade level, CRC included. */
export function selectFrame(level: 1 | 2, four: ArrayLike<number>): Uint8Array {
  const bytes = Array.prototype.slice.call(four) as number[];
  return withCrcA([level === 1 ? SEL_CL1 : SEL_CL2, NVB_SELECT, ...bytes, bcc(bytes)]);
}

/** The frame bytes of an ANTICOLLISION at one cascade level: no CRC, by design. */
export function anticollisionFrame(level: 1 | 2): Uint8Array {
  return Uint8Array.of(level === 1 ? SEL_CL1 : SEL_CL2, NVB_ANTICOLLISION);
}

/** A UID as the parts exchange it: "04A1B2C3D4E5F6", upper case, no prefix. */
export function uidHex(uid: ArrayLike<number>): string {
  return Array.from(uid as ArrayLike<number>)
    .map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0'))
    .join('');
}

/** The bytes of a UID written as `uidHex` writes it. */
export function uidBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(clean.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}
