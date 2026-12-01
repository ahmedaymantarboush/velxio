/**
 * A minimal NTAG21x stand-in on the NFC air, for tests of the reader while the
 * real tag part is built elsewhere. Answers REQA, cascade anticollision, SELECT,
 * READ (30), WRITE (A2, one-byte 0A ACK) and HLTA, as docs/nfc-air-spec.md says.
 */
import { listenNfc } from '../../simulation/nfc/nfcAir';
import { bcc, crcAOk, withCrcA, uidBytes } from '../../simulation/nfc/iso14443a';
import { hexBytes } from './busVectors';

export interface TestCard { uid: string; atqa: string; sak: string; pages: string[] }

/** A tag on the air that answers like an NTAG21x: REQA, cascade, SELECT, READ, WRITE, HLTA. */
export function placeTag(card: TestCard, id = 'tag'): () => void {
  const pages = card.pages.map((p) => Array.from(hexBytes(p.replace(/(..)/g, '$1 ').trim())));
  const uid = Array.from(uidBytes(card.uid));
  const atqa = Array.from(uidBytes(card.atqa));
  let state: 'idle' | 'cl1' | 'cl2' | 'active' | 'halt' = 'idle';
  return listenNfc(id, () => '', {
    onField: (e) => {
      if (!e.on) state = 'idle';
    },
    onFrame: ({ frame }) => {
      const f = Array.from(frame);
      if (f.length === 1 && (f[0] === 0x26 || (f[0] === 0x52 && state === 'halt') || f[0] === 0x52)) {
        if (f[0] === 0x26 && state === 'halt') return null;
        state = 'idle';
        return Uint8Array.from(atqa);
      }
      if (f[0] === 0x93 && f[1] === 0x20) {
        const b = [0x88, ...uid.slice(0, 3)];
        return Uint8Array.from([...b, bcc(b)]);
      }
      if (f[0] === 0x93 && f[1] === 0x70) {
        state = 'cl2';
        return withCrcA([0x04]);
      }
      if (f[0] === 0x95 && f[1] === 0x20) {
        const b = uid.slice(3, 7);
        return Uint8Array.from([...b, bcc(b)]);
      }
      if (f[0] === 0x95 && f[1] === 0x70) {
        state = 'active';
        return withCrcA([parseInt(card.sak, 16)]);
      }
      if (state !== 'active' || !crcAOk(f)) return null;
      if (f[0] === 0x30) {
        const out: number[] = [];
        for (let i = 0; i < 4; i++) out.push(...(pages[f[1] + i] ?? [0, 0, 0, 0]));
        return withCrcA(out);
      }
      if (f[0] === 0xa2) {
        pages[f[1]] = f.slice(2, 6);
        return Uint8Array.from([0x0a]);
      }
      if (f[0] === 0x50) {
        state = 'halt';
        return null;
      }
      return null;
    },
  });
}

