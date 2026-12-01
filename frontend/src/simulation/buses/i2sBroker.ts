/**
 * I2S bus broker (project i2s-2026-12).
 *
 * Matches engine I2S blocks to the parts wired on the same BCLK / WS GPIOs.
 * Engine side (Esp32Bridge) calls ingestTx / serveRx; part side calls
 * attachI2sEndpoint. A part that is not wired to the pins the guest clocks
 * hears nothing and supplies nothing: the broker never falls back to "the only
 * part on the board".
 */

import {
  b64ToBytes,
  fitChannels,
  bytesToB64,
  packInterleaved,
  unpackInterleaved,
  type I2sBits,
  type I2sEndpointHandle,
  type I2sEndpointHandlers,
  type I2sEndpointSpec,
  type I2sFrame,
} from './i2sFrame';

/** One `i2s_frame` event from the worker (guest TX). Pins are resolved GPIOs, or null if unrouted. */
export interface I2sTxEvent {
  port: number;
  rate: number;
  bits: I2sBits;
  channels: 1 | 2;
  bclk: number | null;
  ws: number | null;
  data: number | null;
  /** base64 of interleaved int32 LE, see packInterleaved. */
  pcm: string;
}

/** One `i2s_rx_request` event: the guest RX path is short of `frames`. */
export interface I2sRxRequest {
  port: number;
  rate: number;
  bits: I2sBits;
  channels: 1 | 2;
  bclk: number | null;
  ws: number | null;
  frames: number;
}

interface Entry {
  spec: I2sEndpointSpec;
  handlers: I2sEndpointHandlers;
}

type SendRx = (port: number, rate: number, bits: I2sBits, channels: 1 | 2, pcmB64: string) => void;

export class I2sBroker {
  private entries = new Set<Entry>();
  private transports = new Map<string, SendRx>();

  attach(spec: I2sEndpointSpec, handlers: I2sEndpointHandlers): I2sEndpointHandle {
    for (const e of this.entries) {
      if (e.spec.owner === spec.owner && e.spec.boardId === spec.boardId) {
        this.entries.delete(e); // re-attach of the same part replaces it
      }
    }
    const entry: Entry = { spec, handlers };
    this.entries.add(entry);
    return { dispose: () => void this.entries.delete(entry) };
  }

  /** Engine side: how RX blocks get back to a board's worker. */
  bindBoard(boardId: string, sendRx: SendRx): () => void {
    this.transports.set(boardId, sendRx);
    return () => {
      if (this.transports.get(boardId) === sendRx) this.transports.delete(boardId);
    };
  }

  private matches(e: Entry, boardId: string, bclk: number | null, ws: number | null): boolean {
    if (e.spec.boardId !== undefined && e.spec.boardId !== boardId) return false;
    const { sck, ws: pws } = e.spec.pins;
    // Both clocks must be wired where the guest drives them. A frame whose
    // clock the engine could not resolve to a pad reaches nobody.
    if (sck === undefined || pws === undefined) return false;
    if (bclk === null || ws === null) return false;
    return sck === bclk && pws === ws;
  }

  /** Guest TX block -> every sink wired to its clock pads. Returns the number of sinks reached. */
  ingestTx(boardId: string, ev: I2sTxEvent): number {
    const frame = unpackInterleaved(b64ToBytes(ev.pcm), ev.rate, ev.bits, ev.channels);
    let reached = 0;
    for (const e of [...this.entries]) {
      if (e.spec.role !== 'sink' || !e.handlers.onFrame) continue;
      if (!this.matches(e, boardId, ev.bclk, ev.ws)) continue;
      // A sink with a data pin must sit on the pad the guest drives, when known.
      if (e.spec.pins.sd !== undefined && ev.data !== null && e.spec.pins.sd !== ev.data) continue;
      try {
        e.handlers.onFrame(frame, 'both');
        reached++;
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn('[i2s] sink threw', err);
      }
    }
    return reached;
  }

  /**
   * Guest RX starvation -> ask the wired source for samples and hand them to
   * the worker. Returns the frame supplied, or null if nothing is wired.
   */
  serveRx(boardId: string, req: I2sRxRequest): I2sFrame | null {
    let frame: I2sFrame | null = null;
    for (const e of [...this.entries]) {
      if (e.spec.role !== 'source' || !e.handlers.pull) continue;
      if (!this.matches(e, boardId, req.bclk, req.ws)) continue;
      try {
        frame = e.handlers.pull(req.frames, req.rate, req.bits);
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn('[i2s] source threw', err);
      }
      if (frame) break;
    }
    if (!frame) return null;
    frame = fitChannels(frame, req.channels);
    const send = this.transports.get(boardId);
    send?.(req.port, frame.sampleRate, frame.bits, frame.channels, bytesToB64(packInterleaved(frame)));
    return frame;
  }

  clear(): void {
    this.entries.clear();
    this.transports.clear();
  }
}

export const i2sBroker = new I2sBroker();

export function attachI2sEndpoint(
  spec: I2sEndpointSpec,
  handlers: I2sEndpointHandlers,
): I2sEndpointHandle {
  return i2sBroker.attach(spec, handlers);
}
