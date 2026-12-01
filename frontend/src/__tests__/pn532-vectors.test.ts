/**
 * pn532-vectors.test.ts
 *
 * The PN532 of the tab against the bus vectors it shares with the worker's
 * twin (test/fixtures/i2c-vectors/pn532.json). Every vector runs in both bus
 * flavours. The tag is a minimal NTAG215 stand-in on the air (nfcAir), built
 * from the file's own `cards`, so the reader does its activation for real.
 * Also the negative control (a field with no tag) and the unwired case.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BUS_FLAVOURS, hexBytes, loadBusVectors, replayVector, type VectorHost } from './helpers/busVectors';
import { VirtualPn532, PN532_RULES } from '../simulation/parts/Pn532Part';
import { listenNfc, resetNfcAir } from '../simulation/nfc/nfcAir';
import { bcc, crcAOk, withCrcA, uidBytes } from '../simulation/nfc/iso14443a';
import { busRegistry } from '../simulation/buses';

const VECTORS = loadBusVectors('pn532.json') as ReturnType<typeof loadBusVectors> & {
  cards: Array<{ uid: string; atqa: string; sak: string; pages: string[] }>;
};
const ADDR = parseInt(VECTORS.address, 16);

type Card = (typeof VECTORS.cards)[number];

/** A tag on the air that answers like an NTAG21x: REQA, cascade, SELECT, READ, WRITE, HLTA. */
function placeTag(card: Card, id = 'tag'): () => void {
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

function bareHost(dev: VirtualPn532): VectorHost {
  return {
    start: (read) => {
      dev.start(read);
      return true;
    },
    write: (b) => dev.writeByte(b),
    read: () => dev.readByte(),
    stop: () => dev.stop(),
    inputs: () => {},
  };
}

beforeEach(() => resetNfcAir());
afterEach(() => {
  resetNfcAir();
  busRegistry.clear();
});

describe('pn532, the rules table', () => {
  it('is the format the runner reads', () => {
    expect(VECTORS.format).toBe(1);
    expect(VECTORS.device).toBe('pn532');
    expect(VECTORS.vectors.length).toBeGreaterThanOrEqual(12);
    expect(ADDR).toBe(PN532_RULES.address);
  });
});

describe('pn532, shared bus vectors', () => {
  describe.each(BUS_FLAVOURS)('the model on the air, %s', (flavour) => {
    it.each(VECTORS.vectors.map((v) => [v.name, v] as const))('%s', (_n, vector) => {
      const cards = (vector as unknown as { cards?: Card[] }).cards ?? VECTORS.cards;
      cards.forEach((c, i) => placeTag(c, `tag${i}`));
      const dev = new VirtualPn532({ sourceId: 'reader' });
      replayVector(bareHost(dev), vector, flavour);
    });
  });
});

describe('pn532, negative control and unwired', () => {
  const list = [0x00, 0x00, 0xff, 0x04, 0xfc, 0xd4, 0x4a, 0x01, 0x00, 0xe1, 0x00];
  const run = (dev: VirtualPn532): number[] => {
    dev.start(false);
    list.forEach((b) => dev.writeByte(b));
    dev.stop();
    const take = (n: number) => {
      dev.start(true);
      const out = Array.from({ length: n }, () => dev.readByte());
      dev.stop();
      return out;
    };
    take(7);
    dev.start(true);
    const frame = Array.from({ length: 12 }, () => dev.readByte());
    dev.stop();
    return frame;
  };

  it('control: with a tag in the field the reader reports one target', () => {
    placeTag(VECTORS.cards[0]);
    const frame = run(new VirtualPn532({ sourceId: 'reader' }));
    expect(frame.slice(6, 9)).toEqual([0xd5, 0x4b, 0x01]);
  });

  it('control: with no tag the same traffic reports NbTg 0, so the row above has teeth', () => {
    const frame = run(new VirtualPn532({ sourceId: 'reader' }));
    expect(frame.slice(6, 9)).toEqual([0xd5, 0x4b, 0x00]);
  });

  it('unwired: a reader on no wire is on no bus and raises no diagnostic', () => {
    const heard: unknown[] = [];
    const off = busRegistry.onDiagnostic((d) => heard.push(d));
    new VirtualPn532({ sourceId: 'reader' });
    off();
    expect(heard).toEqual([]);
  });
});
