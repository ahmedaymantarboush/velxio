/**
 * I2S frame contract (project i2s-2026-12).
 *
 * One block of standard-mode (Philips) I2S audio as the ESP32-S3's I2S
 * peripheral moves it, decoded to integers. The engine (QEMU worker) sends
 * TX blocks the guest clocked out and asks for RX blocks the guest clocked in;
 * parts attach as endpoints on the clock pins they are wired to and never see
 * the engine. Pins are GPIO numbers, resolved through the GPIO matrix by the
 * worker (any GPIO can carry BCLK / WS / SD on the S3).
 *
 * Sample format: `left` / `right` hold signed integers LEFT-JUSTIFIED at
 * `bits` (a 16-bit frame holds -32768..32767, a 24-bit frame -8388608..
 * 8388607, in the low `bits` of each Int32 as a plain signed value, not
 * shifted into the top). A mono stream (`channels` 1) puts everything in
 * `left`; `right` is then empty.
 */

export type I2sBits = 8 | 16 | 24 | 32;

export interface I2sFrame {
  sampleRate: number;
  bits: I2sBits;
  channels: 1 | 2;
  left: Int32Array;
  right: Int32Array;
}

/** Which slot a sink should listen to; 'both' for a stereo-capable part. */
export type I2sSlot = 'L' | 'R' | 'both';

export interface I2sPins {
  /** Bit clock (BCLK / SCK) GPIO. */
  sck?: number;
  /** Word select (WS / LRCLK) GPIO. */
  ws?: number;
  /** Serial data GPIO. */
  sd?: number;
}

export interface I2sEndpointSpec {
  /** Component id, for diagnostics and so one part cannot attach twice. */
  owner: string;
  pins: I2sPins;
  /** 'sink' consumes TX frames (an amplifier); 'source' supplies RX frames (a microphone). */
  role: 'sink' | 'source';
  /** Board whose engine the part is wired to; defaults to every board. */
  boardId?: string;
}

export interface I2sEndpointHandlers {
  /** Sink: a block the guest transmitted on the wires this endpoint sits on. */
  onFrame?(frame: I2sFrame, slot: I2sSlot): void;
  /**
   * Source: the guest wants `n` frames at `sampleRate` / `bits`. Return fewer
   * (or null) when nothing is playing; the engine pads with the part's own
   * idle level, never with invented audio.
   */
  pull?(n: number, sampleRate: number, bits: I2sBits): I2sFrame | null;
}

export interface I2sEndpointHandle {
  dispose(): void;
}

/** Wire format of one `i2s_frame` / `i2s_rx` payload: interleaved int32 LE, base64. */
export function packInterleaved(frame: I2sFrame): Uint8Array {
  const n = Math.max(frame.left.length, frame.channels === 2 ? frame.right.length : 0);
  const out = new Int32Array(n * frame.channels);
  for (let i = 0; i < n; i++) {
    if (frame.channels === 2) {
      out[2 * i] = frame.left[i] ?? 0;
      out[2 * i + 1] = frame.right[i] ?? 0;
    } else {
      out[i] = frame.left[i] ?? 0;
    }
  }
  return new Uint8Array(out.buffer);
}

export function unpackInterleaved(
  bytes: Uint8Array,
  sampleRate: number,
  bits: I2sBits,
  channels: 1 | 2,
): I2sFrame {
  const copy = new Uint8Array(bytes.byteLength - (bytes.byteLength % 4));
  copy.set(bytes.subarray(0, copy.length));
  const all = new Int32Array(copy.buffer);
  const n = Math.floor(all.length / channels);
  const left = new Int32Array(n);
  const right = new Int32Array(channels === 2 ? n : 0);
  for (let i = 0; i < n; i++) {
    left[i] = all[i * channels];
    if (channels === 2) right[i] = all[i * channels + 1];
  }
  return { sampleRate, bits, channels, left, right };
}

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

/**
 * Fit a source's block to the channel count the guest clocked in. A guest that
 * reads one slot (mono RX, e.g. an INMP441 on the left slot) takes one int32
 * per frame from the worker's ring; a stereo block pushed unchanged would be
 * read as L,R,L,R... at half rate with zeros between the samples. The mono
 * slot is the one the source drives: left, or right when left is silent.
 */
export function fitChannels(frame: I2sFrame, channels: 1 | 2): I2sFrame {
  if (frame.channels === channels) return frame;
  if (channels === 1) {
    const rightOnly = frame.right.length > 0 && frame.left.every((v) => v === 0);
    return {
      sampleRate: frame.sampleRate,
      bits: frame.bits,
      channels: 1,
      left: rightOnly ? frame.right : frame.left,
      right: new Int32Array(0),
    };
  }
  return {
    sampleRate: frame.sampleRate,
    bits: frame.bits,
    channels: 2,
    left: frame.left,
    right: frame.left.slice(),
  };
}
