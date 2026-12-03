/**
 * GDB Remote Serial Protocol (RSP) client for the ESP32 debug panel.
 *
 * Talks to the backend's esp32-debug WebSocket, which transparently proxies
 * to the worker's gdbstub (-gdb tcp:127.0.0.1:PORT on the QEMU the worker
 * embeds). Frames are binary; the wire is the plain RSP byte stream
 * ($packet#cc, '+' acks, 0x03 interrupt).
 *
 * Session shape (verified against the embedded QEMU 9.2 gdbstub):
 *  - the guest starts HALTED (debug starts use -S): the panel handshakes,
 *    then Continue runs the firmware;
 *  - after that first stopped state, Ctrl-C (0x03) interrupts the running
 *    guest — this is what Pause sends;
 *  - the PC's place in the 'g' dump depends on the chip: register 0 on Xtensa
 *    (RSP_PC_INDEX), register 32 on RISC-V (see utils/esp32DebugKinds.ts).
 *    Registers are shown raw, indexed.
 */

/** PC index in the Xtensa 'g' dump. */
export const RSP_PC_INDEX = 0;

/** Splits an incoming byte stream into RSP packets. Pure, so the tests
 * drive it without a WebSocket. Interrupt bytes and acks are consumed
 * silently — the stub never sends those to us. */
export class RspCodec {
  private pending: number[] = [];

  /** Feed bytes; returns completed packet payloads (without $/#/checksum) in
   * order, empty when only a partial packet has arrived. */
  feed(bytes: Uint8Array): string[] {
    for (const b of bytes) this.pending.push(b);
    const out: string[] = [];
    for (;;) {
      const start = this.pending.indexOf(0x24); // '$'
      if (start < 0) {
        this.pending = [];
        break;
      }
      const hash = this.pending.indexOf(0x23, start); // '#'
      if (hash < 0 || this.pending.length < hash + 3) {
        this.pending = this.pending.slice(start);
        break;
      }
      out.push(String.fromCharCode(...this.pending.slice(start + 1, hash)));
      this.pending = this.pending.slice(hash + 3);
    }
    return out;
  }
}

export function rspEncode(payload: string): Uint8Array {
  const body = new TextEncoder().encode(payload);
  let sum = 0;
  for (const b of body) sum = (sum + b) & 0xff;
  const hex = sum.toString(16).padStart(2, '0');
  const out = new Uint8Array(body.length + 4);
  out[0] = 0x24; // $
  out.set(body, 1);
  out[body.length + 1] = 0x23; // #
  out[body.length + 2] = hex.charCodeAt(0);
  out[body.length + 3] = hex.charCodeAt(1);
  return out;
}

export const RSP_INTERRUPT = new Uint8Array([0x03]);

/** 'g' reply (hex string, 4 bytes per register, little-endian) → registers. */
export function parseRegisters(hex: string): number[] {
  const regs: number[] = [];
  for (let i = 0; i + 8 <= hex.length; i += 8) {
    const b0 = parseInt(hex.slice(i, i + 2), 16);
    const b1 = parseInt(hex.slice(i + 2, i + 4), 16);
    const b2 = parseInt(hex.slice(i + 4, i + 6), 16);
    const b3 = parseInt(hex.slice(i + 6, i + 8), 16);
    if ([b0, b1, b2, b3].some(Number.isNaN)) break;
    regs.push((b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0);
  }
  return regs;
}

export type DebugState = 'disconnected' | 'connecting' | 'running' | 'stopped';

export interface StopInfo {
  /** Signal number from the T packet (5 = breakpoint/trap, 2 = interrupt). */
  signal: number;
}

export interface DebugClientEvents {
  onState(state: DebugState): void;
  onStop?(info: StopInfo): void;
  onError(message: string): void;
}

export class Esp32DebugClient {
  private ws: WebSocket | null = null;
  private codec = new RspCodec();
  private queue: ((payload: string) => void)[] = [];
  state: DebugState = 'disconnected';
  private readonly events: DebugClientEvents;

  constructor(events: DebugClientEvents) {
    this.events = events;
  }

  private setState(state: DebugState) {
    // Dedupe: the handshake reports 'stopped' twice (the '?' reply in
    // dispatch, then the explicit call after stopReason), and without this
    // guard the panel's stopped-handler runs twice — applying breakpoints
    // and RESUMING twice. The duplicate 'c' then sits buffered in the stub
    // and cancels the next stop the moment it lands.
    if (this.state === state) return;
    this.state = state;
    this.events.onState(state);
  }

  connect(url: string): void {
    this.disconnect();
    this.codec = new RspCodec();
    this.setState('connecting');
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      // The backend primes the stub itself; our handshake then runs on the
      // proxied channel like any other command.
      this.command('qSupported')
        .then(() => this.stopReason())
        .then(() => this.setState('stopped'))
        .catch(() => {
          // '?' may answer empty on some paths; a connected session that
          // never reported a stop is treated as running.
          if (this.state === 'connecting') this.setState('running');
        });
    };
    ws.onmessage = (ev: MessageEvent) => {
      if (typeof ev.data === 'string') {
        try {
          const j = JSON.parse(ev.data);
          if (j && j.type === 'error') this.events.onError(String(j.message));
        } catch {
          /* not JSON: ignore */
        }
        return;
      }
      for (const payload of this.codec.feed(new Uint8Array(ev.data as ArrayBuffer))) {
        this.dispatch(payload);
      }
    };
    ws.onerror = () => this.events.onError('Debug connection failed.');
    ws.onclose = () => {
      this.ws = null;
      this.setState('disconnected');
    };
  }

  disconnect(): void {
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.onclose = null;
        ws.close();
      } catch {
        /* already closed */
      }
    }
    this.setState('disconnected');
  }

  /** An unsolicited stop (T packet) or the answer to the oldest command. */
  private dispatch(payload: string): void {
    if (payload.startsWith('T') && this.queue.length === 0) {
      const sig = parseInt(payload.slice(1, 3), 16);
      this.setState('stopped');
      this.events.onStop?.({ signal: Number.isNaN(sig) ? 0 : sig });
      return;
    }
    const waiter = this.queue.shift();
    if (waiter) {
      if (payload.startsWith('T')) {
        const sig = parseInt(payload.slice(1, 3), 16);
        this.setState('stopped');
        this.events.onStop?.({ signal: Number.isNaN(sig) ? 0 : sig });
      }
      waiter(payload);
    }
  }

  private sendRaw(bytes: Uint8Array): void {
    this.ws?.send(bytes);
  }

  /** Send one packet and resolve with its reply payload. */
  command(payload: string): Promise<string> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('debug socket not open'));
        return;
      }
      this.queue.push(resolve);
      this.sendRaw(rspEncode(payload));
    });
  }

  /** A command whose reply is a stop packet that may take arbitrarily long
   * (continue/step): resolves on the T packet. */
  private commandUntilStop(payload: string): Promise<string> {
    return this.command(payload);
  }

  async stopReason(): Promise<StopInfo> {
    const r = await this.command('?');
    const sig = parseInt(r.slice(1, 3), 16);
    return { signal: Number.isNaN(sig) ? 0 : sig };
  }

  /** Pause the running guest (the 0x03 interrupt; works once the session
   * has seen a stopped state, which a -S debug start guarantees). */
  pause(): void {
    this.sendRaw(RSP_INTERRUPT);
  }

  async resume(): Promise<void> {
    this.setState('running');
    await this.commandUntilStop('c');
  }

  async step(): Promise<void> {
    this.setState('running');
    await this.commandUntilStop('s');
  }

  async readRegisters(): Promise<number[]> {
    return parseRegisters(await this.command('g'));
  }

  async readMemory(addr: number, len: number): Promise<Uint8Array> {
    const hex = await this.command(`m${addr.toString(16)},${len.toString(16)}`);
    const out = new Uint8Array(Math.floor(hex.length / 2));
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return out;
  }

  async addBreakpoint(addr: number): Promise<void> {
    const r = await this.command(`Z0,${addr.toString(16)},1`);
    if (r !== 'OK') throw new Error(`breakpoint refused: ${r}`);
  }

  async removeBreakpoint(addr: number): Promise<void> {
    const r = await this.command(`z0,${addr.toString(16)},1`);
    if (r !== 'OK') throw new Error(`breakpoint remove refused: ${r}`);
  }
}
