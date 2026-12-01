/**
 * nfcAir — the field between an NFC reader and a tag. The medium the
 * simulator never had.
 *
 * WHAT WAS MISSING. Every other link on the canvas is a wire, and a wire is a
 * thing the user draws between two pads. A 13.56 MHz field is the one link
 * with no wire: a PN532 turns its antenna on and a passive NTAG lying on it
 * answers, sharing nothing with the reader but the field. Without a layer for
 * that, the reader part has nothing to talk to and the tag part has no one to
 * answer — the same hole `simulation/ir/irAir.ts` filled for infrared.
 *
 * WHAT THIS IS. One process-wide bus, the shape irAir already uses. A reader
 * publishes field on/off and the frames it transmits; every listening tag
 * hears them and may answer. There is no geometry: not distance, not angle,
 * not which board a part is wired to, not which way the antenna points. Two
 * parts at opposite corners of the canvas are as coupled as two parts
 * touching, which is the point — placing a reader and a tag has already
 * expressed the only intent that matters.
 *
 * SYNCHRONOUS, ON PURPOSE. `exchange()` returns the answers before it
 * returns: no timers, no delays, no `Date.now()` in the path. A real tag
 * answers in 80 to 800 µs and a real reader gives up on `tRESP`; both belong
 * to the parts, measured on the guest clock of the board each sits on, never
 * to the air. Anything the air paced itself would be wrong on every board
 * with a different clock.
 *
 * FRAMES WITH THEIR CHECKSUMS. The air carries the bytes as they leave an
 * antenna, CRC_A included, and touches none of them. A tag that answers with
 * a wrong CRC has to fail the way a real one does — the reader reporting a
 * checksum error to the sketch — and not by looking mute. The arithmetic is
 * in `iso14443a.ts`.
 *
 * CHANNELS. By default every tag hears every reader, which is what a room
 * does. A part may carry a `channel` — any short string — to build isolated
 * pairs when a project has several links that must not cross:
 *
 *   a tag with NO channel hears everything;
 *   a tag WITH a channel hears only readers carrying the same one.
 *
 * Matching is on the trimmed, lower-cased string, because a user typing
 * "Door" in one dialog and "door" in the other meant the same link.
 *
 * A READER NEVER HEARS ITSELF. `sourceId` is the emitting component and it is
 * skipped on delivery, so a board with a reader and a tag emulator on one
 * canvas cannot talk to itself by accident.
 */

import { crcA, uidHex } from './iso14443a';

/** What a tag in the field looks like from outside, for the worker's copy. */
export interface NfcCardSnapshot {
  /** Seven bytes, hex, upper case: what the reader reports as NFCID1. */
  uid: string;
  /** The ATQA the tag answers REQA with, hex (2 bytes). */
  atqa: string;
  /** The SAK of its last select, hex (1 byte). */
  sak: string;
  /** Memory as four-byte pages, hex, index = page number, page 0 first. */
  pages: string[];
  /** NTAG21x PWD_AUTH password, hex. Empty for a tag that has none. */
  pwd?: string;
  /** The PACK the tag answers PWD_AUTH with, hex. */
  pack?: string;
  /** Whether the tag has been authenticated in this field session. */
  auth?: boolean;
}

/** A field transition. The reader turned its antenna on or off. */
export interface NfcFieldEvent {
  kind: 'field';
  on: boolean;
  /** The reader whose antenna this is. */
  sourceId: string;
  channel: string;
  atMs: number;
}

/** A frame crossing the air, from a reader to every tag in its field. */
export interface NfcFrameEvent {
  kind: 'frame';
  /** Bytes as transmitted, CRC_A included when the frame carries one. */
  frame: Uint8Array;
  sourceId: string;
  channel: string;
  atMs: number;
}

/** What a tag answers: the frame it transmits, or null for silence. */
export interface NfcAnswer {
  tagId: string;
  frame: Uint8Array;
}

/**
 * What a tag part implements. `onFrame` returns the frame the tag
 * transmits, or null when it stays silent (not selected, not addressed, no
 * answer due). `onField` is the field transition, where a tag resets to IDLE
 * on power-up and forgets its HALT on power-down. `card` is the snapshot the
 * worker's copy is built from, read at attach time and after every change.
 */
export interface NfcTagSink {
  onField?: (event: NfcFieldEvent) => void;
  onFrame?: (event: NfcFrameEvent) => Uint8Array | null;
  card?: () => NfcCardSnapshot | null;
}

interface TagEntry {
  id: string;
  /** Read at delivery, so retuning a tag needs no resubscribe. */
  channel: () => string;
  sink: NfcTagSink;
}

const tags = new Set<TagEntry>();

/**
 * Who wants to know when the room changes.
 *
 * A reader's copy of the cards lives in the QEMU worker, handed over in its
 * record and refreshed when something changes. The only trigger the parts had
 * was the reader's own field turning on, which the WORKER does for itself when
 * it runs the firmware: the tab never sees that command, so a tag that attached
 * after the reader (every project: parts attach in canvas order) never reached
 * the worker at all and the sketch read NO TAG for ever. The air itself is what
 * changed, so the air says so.
 */
const changeListeners = new Set<() => void>();

export function onNfcAirChange(cb: () => void): () => void {
  changeListeners.add(cb);
  return () => {
    changeListeners.delete(cb);
  };
}

function notifyChange(): void {
  for (const cb of changeListeners) {
    try {
      cb();
    } catch {
      // One broken reader must not stop the others from hearing the change.
    }
  }
}

/** Counters for the console and the conformance tests. Never load-bearing. */
export const nfcAirStats = {
  exchanges: 0,
  delivered: 0,
  answered: 0,
  tags: 0,
  fieldOn: new Set<string>(),
  lastFrame: null as NfcFrameEvent | null,
  lastAnswers: [] as NfcAnswer[],
};
if (typeof globalThis !== 'undefined') {
  (globalThis as Record<string, unknown>)['__velxioNfcAir'] = nfcAirStats;
}

const normalizeChannel = (c: string | null | undefined): string =>
  typeof c === 'string' ? c.trim().toLowerCase() : '';

/**
 * A tag with no channel hears everything; one with a channel hears only its
 * own. Stated in one place so the parts cannot drift apart.
 */
export function channelHears(tagChannel: string, readerChannel: string): boolean {
  const own = normalizeChannel(tagChannel);
  return own === '' || own === normalizeChannel(readerChannel);
}

/**
 * Put a tag in the room. `channel` is a getter, not a value: a tag's channel
 * is a component property the user can change while the simulation runs, and
 * re-reading it at delivery is cheaper and more honest than tearing the
 * subscription down and building it again.
 */
export function listenNfc(id: string, channel: () => string, sink: NfcTagSink): () => void {
  const entry: TagEntry = { id, channel, sink };
  tags.add(entry);
  nfcAirStats.tags = tags.size;
  notifyChange();
  return () => {
    tags.delete(entry);
    nfcAirStats.tags = tags.size;
    notifyChange();
  };
}

/**
 * Turn a reader's antenna on or off. A tag hears it only if it is in that
 * reader's channel; a tag that is in no channel hears every reader's field.
 */
export function setField(readerId: string, on: boolean, channel?: string): void {
  const ch = normalizeChannel(channel);
  if (on) nfcAirStats.fieldOn.add(readerId);
  else nfcAirStats.fieldOn.delete(readerId);
  const event: NfcFieldEvent = { kind: 'field', on, sourceId: readerId, channel: ch, atMs: Date.now() };
  for (const tag of tags) {
    if (!channelHears(tag.channel(), ch)) continue;
    try {
      tag.sink.onField?.(event);
    } catch {
      // One broken tag must not stop the others.
    }
  }
}

/** Whether this reader's field is on. The part's own bookkeeping and its lamp. */
export function fieldIsOn(readerId: string): boolean {
  return nfcAirStats.fieldOn.has(readerId);
}

/**
 * Send a frame. Returns one answer per tag that took it — an empty array is
 * the answer a caller should say out loud, because "the tag was not read" and
 * "there was no tag" look identical on a canvas and only one of them is the
 * user's mistake.
 */
export function exchange(req: {
  sourceId: string;
  frame: ArrayLike<number>;
  channel?: string;
}): NfcAnswer[] {
  const frame = Uint8Array.from(Array.from(req.frame));
  if (!frame.length) return [];
  const ch = normalizeChannel(req.channel);
  const event: NfcFrameEvent = {
    kind: 'frame',
    frame,
    sourceId: req.sourceId,
    channel: ch,
    atMs: Date.now(),
  };
  nfcAirStats.exchanges++;
  nfcAirStats.lastFrame = event;

  const answers: NfcAnswer[] = [];
  for (const tag of tags) {
    if (tag.id === req.sourceId) continue;
    if (!channelHears(tag.channel(), ch)) continue;
    nfcAirStats.delivered++;
    try {
      const answer = tag.sink.onFrame?.(event);
      if (answer && answer.length) answers.push({ tagId: tag.id, frame: Uint8Array.from(answer) });
    } catch {
      // One broken tag must not stop the others, and must not read as mute.
    }
  }
  nfcAirStats.answered += answers.length;
  nfcAirStats.lastAnswers = answers;
  return answers;
}

/**
 * The tags a reader can see, as the snapshots the worker's copy is built
 * from: every tag in its channel, in registration order. A reader with a
 * channel gets its own tags; one without gets every tag in the room, which is
 * what it can hear.
 */
export function cardsOnAir(readerChannel?: string): NfcCardSnapshot[] {
  const ch = normalizeChannel(readerChannel);
  const out: NfcCardSnapshot[] = [];
  for (const tag of tags) {
    if (!channelHears(tag.channel(), ch)) continue;
    try {
      const card = tag.sink.card?.();
      if (card) out.push(card);
    } catch {
      // A tag that cannot describe itself is not in the worker's field either.
    }
  }
  return out;
}

/** Drop every tag and every field. Tests only — a part releases its own subscription. */
export function resetNfcAir(): void {
  tags.clear();
  nfcAirStats.exchanges = 0;
  nfcAirStats.delivered = 0;
  nfcAirStats.answered = 0;
  nfcAirStats.tags = 0;
  nfcAirStats.fieldOn.clear();
  nfcAirStats.lastFrame = null;
  nfcAirStats.lastAnswers = [];
}

/** Re-exported so a part has one import for the frame helpers it needs most. */
export { crcA, uidHex };
