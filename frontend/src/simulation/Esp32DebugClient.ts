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
  /** Hardware watchpoint that fired, from the T packet's watch/rwatch/awatch field. */
  watch?: { kind: 'write' | 'read' | 'access'; addr: number };
  /** Thread (core) that stopped: 1 = CPU0, 2 = CPU1, when the stub says. */
  thread?: number;
}

/** Read the useful fields out of a stop reply ("T05watch:3fc90000;thread:01;"). */
export function parseStopReply(payload: string): StopInfo {
  const sig = parseInt(payload.slice(1, 3), 16);
  const info: StopInfo = { signal: Number.isNaN(sig) ? 0 : sig };
  for (const field of payload.slice(3).split(';')) {
    const m = /^(watch|rwatch|awatch):([0-9a-fA-F]+)$/.exec(field);
    if (m) info.watch = { kind: m[1] === 'watch' ? 'write' : m[1] === 'rwatch' ? 'read' : 'access', addr: parseInt(m[2], 16) };
    const t = /^thread:(?:p[0-9a-fA-F]+\.)?([0-9a-fA-F]+)$/.exec(field);
    if (t) info.thread = parseInt(t[1], 16);
  }
  return info;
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
  /** Watchpoints currently armed in the stub, as 'kind:addr:len'. */
  private watchpoints = new Map<string, { kind: 'write' | 'read' | 'access'; addr: number; len: number }>();
  /** Breakpoint addresses armed in the stub. */
  private breakpoints = new Set<number>();
  /** True when the last stop was a watchpoint hit (the stop is BEFORE the access). */
  private stoppedOnWatch = false;
  /** While > 0 a stop reply is internal (the step over a watchpoint) and is not reported. */
  private quiet = 0;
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
      // The stub's session is gone with the socket: nothing is armed any more,
      // so the idempotent add must not skip a re-arm on the next connection.
      this.watchpoints.clear();
      this.breakpoints.clear();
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
    this.watchpoints.clear();
    this.breakpoints.clear();
    this.stoppedOnWatch = false;
    this.quiet = 0;
    this.queue = [];
    this.setState('disconnected');
  }

  /** An unsolicited stop (T packet) or the answer to the oldest command. */
  private dispatch(payload: string): void {
    if (payload.startsWith('T') && this.queue.length === 0) {
      const info = parseStopReply(payload);
      this.stoppedOnWatch = !!info.watch;
      this.setState('stopped');
      this.events.onStop?.(info);
      return;
    }
    const waiter = this.queue.shift();
    if (waiter) {
      if (payload.startsWith('T') && this.quiet === 0) {
        const info = parseStopReply(payload);
        this.stoppedOnWatch = !!info.watch;
        this.setState('stopped');
        this.events.onStop?.(info);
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

  /**
   * Two QEMU stub behaviours make a plain continue/step loop in place:
   *  - a watchpoint hit is reported BEFORE the access executes, and a step or
   *    continue from there hits the same watchpoint again at the same pc;
   *  - with any watchpoint armed, a continue from a pc that has a breakpoint
   *    stops there again at once.
   * Like gdb, take the blockers out, execute that one instruction, put them
   * back. `pc` is the current pc when the caller knows it (needed for the
   * breakpoint case).
   */
  private async stepOverBlockers(pc?: number): Promise<{ stepped: boolean; reply?: string; landedOnBreakpoint?: boolean }> {
    const onBp = pc !== undefined && this.breakpoints.has(pc);
    const needWatch = this.stoppedOnWatch && this.watchpoints.size > 0;
    const needBp = onBp && this.watchpoints.size > 0;
    if (!needWatch && !needBp) return { stepped: false };
    this.stoppedOnWatch = false;
    const armedW = [...this.watchpoints.values()];
    const armedB = [...this.breakpoints];
    let reply: string | undefined;
    let landedOnBreakpoint = false;
    try {
      for (const w of armedW) await this.removeWatchpoint(w.kind, w.addr, w.len);
      if (onBp) await this.removeBreakpoint(pc!);
      this.quiet++;
      try {
        reply = await this.command('s');
      } finally {
        this.quiet--;
      }
    } finally {
      // Always put the stub back the way the client map says it is. The maps
      // are only touched by successful add/remove, so re-adding whatever is
      // missing rebuilds them from what actually got armed.
      let rearmError: unknown;
      for (const addr of armedB) {
        if (this.breakpoints.has(addr)) continue;
        try {
          await this.addBreakpoint(addr);
        } catch (e) {
          rearmError ??= e;
        }
      }
      for (const w of armedW) {
        if (this.watchpoints.has(`${w.kind}:${w.addr}:${w.len}`)) continue;
        try {
          await this.addWatchpoint(w.kind, w.addr, w.len);
        } catch (e) {
          rearmError ??= e;
        }
      }
      if (rearmError) this.events.onError(`re-arming breakpoints/watchpoints failed: ${String(rearmError)}`);
    }
    // The quiet step ran with the blockers out. If it landed on a breakpoint
    // address that stop would be lost; detect it. Known limit: a watched range
    // touched by that one instruction is not reported either (the stub had the
    // watchpoints removed while it ran).
    if (reply !== undefined && reply.startsWith('T')) {
      try {
        const regs = await this.readRegisters();
        landedOnBreakpoint = regs.length > 0 && this.breakpoints.has(regs[0]);
      } catch {
        /* leave false */
      }
    }
    return { stepped: true, reply, landedOnBreakpoint };
  }

  private reportStop(reply: string): void {
    const info = parseStopReply(reply);
    this.stoppedOnWatch = !!info.watch;
    this.setState('stopped');
    this.events.onStop?.(info);
  }

  async resume(pc?: number): Promise<void> {
    const r = await this.stepOverBlockers(pc);
    if (r.stepped && r.landedOnBreakpoint && r.reply) {
      this.reportStop(r.reply);
      return;
    }
    this.setState('running');
    await this.commandUntilStop('c');
  }

  async step(pc?: number): Promise<void> {
    const r = await this.stepOverBlockers(pc);
    if (r.stepped) {
      // the instruction stepped over the blocker IS the user's step
      if (r.reply) this.reportStop(r.reply);
      return;
    }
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
    // Idempotent: the stub keeps one entry per Z0 it receives, so a second Z0
    // for the same address would leave a breakpoint behind after one z0.
    if (this.breakpoints.has(addr)) return;
    const r = await this.command(`Z0,${addr.toString(16)},1`);
    if (r !== 'OK') throw new Error(`breakpoint refused: ${r}`);
    this.breakpoints.add(addr);
  }

  /** Pick the core the next g/m/s/c commands act on (1 = CPU0, 2 = CPU1). */
  async selectCore(thread: number): Promise<void> {
    const r = await this.command(`Hg${thread.toString(16)}`);
    if (r !== 'OK') throw new Error(`core select refused: ${r}`);
    const c = await this.command(`Hc${thread.toString(16)}`);
    if (c !== 'OK') throw new Error(`core select refused: ${c}`);
  }

  /** Threads the stub lists: one per CPU core. */
  async listCores(): Promise<number[]> {
    const out: number[] = [];
    let r = await this.command('qfThreadInfo');
    while (r.startsWith('m')) {
      for (const t of r.slice(1).split(',')) {
        const n = parseInt(t.replace(/^p[0-9a-fA-F]+\./, ''), 16);
        if (!Number.isNaN(n)) out.push(n);
      }
      r = await this.command('qsThreadInfo');
    }
    return out;
  }

  /** Stop when the guest writes (Z2), reads (Z3) or touches (Z4) [addr, addr+len). */
  async addWatchpoint(kind: 'write' | 'read' | 'access', addr: number, len: number): Promise<void> {
    // Idempotent for the same reason as addBreakpoint: the panel re-applies its
    // lists at every stop, and QEMU's stub stacks duplicate watchpoints, so one
    // z would no longer disarm the watch (the step over it then re-hits it).
    if (this.watchpoints.has(`${kind}:${addr}:${len}`)) return;
    const z = kind === 'write' ? 2 : kind === 'read' ? 3 : 4;
    const r = await this.command(`Z${z},${addr.toString(16)},${len.toString(16)}`);
    if (r !== 'OK') throw new Error(`watchpoint refused: ${r || 'not supported'}`);
    this.watchpoints.set(`${kind}:${addr}:${len}`, { kind, addr, len });
  }

  async removeWatchpoint(kind: 'write' | 'read' | 'access', addr: number, len: number): Promise<void> {
    // Not armed in the stub: nothing to remove (a queued removal may name a
    // watch that was never sent).
    if (!this.watchpoints.has(`${kind}:${addr}:${len}`)) return;
    const z = kind === 'write' ? 2 : kind === 'read' ? 3 : 4;
    const r = await this.command(`z${z},${addr.toString(16)},${len.toString(16)}`);
    if (r !== 'OK') throw new Error(`watchpoint remove refused: ${r}`);
    this.watchpoints.delete(`${kind}:${addr}:${len}`);
  }

  async removeBreakpoint(addr: number): Promise<void> {
    if (!this.breakpoints.has(addr)) return;
    const r = await this.command(`z0,${addr.toString(16)},1`);
    if (r !== 'OK') throw new Error(`breakpoint remove refused: ${r}`);
    this.breakpoints.delete(addr);
  }
}
