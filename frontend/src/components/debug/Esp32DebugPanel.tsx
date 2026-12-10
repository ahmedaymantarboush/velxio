/**
 * ESP32 debug panel: pause / continue / step, breakpoints by function name
 * or address, PC + registers, against the gdbstub of the board's QEMU
 * worker (proxied by /api/simulation/esp32-debug/{clientId}).
 *
 * How a session goes (the flags Esp32Bridge puts on start_esp32):
 *   1. "Enable debugging" marks the bridge; the NEXT start runs the worker
 *      with a gdbstub and the guest halted at the reset vector.
 *   2. The panel connects, applies the breakpoints, and (default) continues
 *      straight away — the halt exists because the stub ignores Ctrl-C on a
 *      session that never stopped, not because anyone wants to stare at ROM.
 *   3. Pause then interrupts the guest anywhere.
 *
 * Honest limits (surfaced in the footer, not hidden):
 *   - instruction-level step only; no source lines, no locals;
 *   - registers are raw hex in QEMU's numbering: Xtensa register 0 = PC,
 *     RISC-V (ESP32-C3) x0..x31 then PC as register 32; no names beyond that;
 *   - flash reads through the instruction-bus window return zeros until the
 *     guest sets up its cache (early boot), exact afterwards;
 *   - CPU0 only.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Esp32DebugClient, type DebugState, type StopInfo } from '../../simulation/Esp32DebugClient';
import { apiBase } from '../../simulation/Esp32Bridge';
import { getEsp32Bridge } from '../../store/useSimulatorStore';
import { Esp32LiveSections } from './Esp32LiveSections';
import { useDebugStore } from '../../store/useDebugStore';
import { rspPcIndex, rspRegisterName } from '../../utils/esp32DebugKinds';
import { functionAt, type ElfFunction } from '../../utils/elfSymbols';
import { xtensaBacktrace, xtensaNamedRegisters, type Frame } from '../../utils/xtensaDebug';
import { resolveAddress, filterSymbols, hexdumpRows, type WatchKind } from '../../utils/debugView';
import './Esp32DebugPanel.css';

/** Retries for the connect that races the worker's gdbstub startup. */
const CONNECT_RETRIES = 2;

interface Props {
  boardId: string;
  /** RISC-V board (ESP32-C3): the PC is register 32, not 0. */
  riscv?: boolean;
  /** Parent closes the panel (debug stays armed on the bridge). */
  onClose: () => void;
}

const hex = (n: number, pad = 8) => '0x' + n.toString(16).padStart(pad, '0');

interface Watch {
  id: number;
  label: string;
  addr: number;
  len: number;
  kind: WatchKind;
  /** Bytes at the last stop, to show the value and flag a change. */
  value?: Uint8Array;
  changed?: boolean;
}
const MEM_BYTES = 256;
const bytesHex = (b: Uint8Array) => [...b].reverse().map((x) => x.toString(16).padStart(2, '0')).join('');

export function Esp32DebugPanel({ boardId, riscv = false, onClose }: Props) {
  const symbols = useDebugStore((s) => s.symbols);
  const symbolsSource = useDebugStore((s) => s.symbolsSource);
  const dataSymbols = useDebugStore((s) => s.dataSymbols);
  const breakpoints = useDebugStore((s) => s.breakpoints);
  const addBreakpoint = useDebugStore((s) => s.addBreakpoint);
  const removeBreakpoint = useDebugStore((s) => s.removeBreakpoint);

  const [state, setState] = useState<DebugState>('disconnected');
  const [error, setError] = useState<string | null>(null);
  const [pc, setPc] = useState<number | null>(null);
  const [regs, setRegs] = useState<number[]>([]);
  const [showAllRegs, setShowAllRegs] = useState(false);
  const [regFmt, setRegFmt] = useState<'hex' | 'dec' | 'bin'>('hex');
  const prevRegs = useRef<number[]>([]);
  const [changedRegs, setChangedRegs] = useState<Set<number>>(new Set());
  const [frames, setFrames] = useState<Frame[]>([]);
  const [btNote, setBtNote] = useState('');
  const [stopInfo, setStopInfo] = useState<StopInfo | null>(null);
  const [cores, setCores] = useState<number[]>([]);
  const [core, setCore] = useState(1);
  const [watches, setWatches] = useState<Watch[]>([]);
  const watchesRef = useRef<Watch[]>([]);
  useEffect(() => { watchesRef.current = watches; }, [watches]);
  const nextWatchId = useRef(1);
  const [watchInput, setWatchInput] = useState('');
  const [watchKind, setWatchKind] = useState<WatchKind>('write');
  const [memInput, setMemInput] = useState('');
  const [memAddr, setMemAddr] = useState<number | null>(null);
  const memAddrRef = useRef<number | null>(null);
  const [mem, setMem] = useState<Uint8Array | null>(null);
  const memShown = useRef<{ addr: number; bytes: Uint8Array } | null>(null);
  const [memPrev, setMemPrev] = useState<Uint8Array | null>(null);
  const [memError, setMemError] = useState('');
  const retriesLeft = useRef(CONNECT_RETRIES);
  /** The auto-continue after the halted start fires once per session. */
  const autoContinued = useRef(false);
  const [bpInput, setBpInput] = useState('');
  const [armed, setArmed] = useState(false);
  const clientRef = useRef<Esp32DebugClient | null>(null);

  const fnAtPc: ElfFunction | null = useMemo(
    () => (pc !== null ? functionAt(symbols, pc) : null),
    [symbols, pc],
  );

  const refreshMemory = async (client: Esp32DebugClient) => {
    const addr = memAddrRef.current;
    if (addr === null) return;
    try {
      const b = await client.readMemory(addr, MEM_BYTES);
      if (b.length === 0) {
        setMemError('Nothing readable at that address.');
        setMem(null);
        return;
      }
      setMemError('');
      const shown = memShown.current;
      setMemPrev(shown && shown.addr === addr ? shown.bytes : null);
      memShown.current = { addr, bytes: b };
      setMem(b);
    } catch {
      setMemError('Could not read memory there.');
    }
  };

  // Live memory: while the guest is NOT stopped, the shown range is read from the
  // running guest through the simulation socket (no halt, no gdb session).
  useEffect(() => {
    if (state === 'stopped' || memAddr === null) return;
    let stop = false;
    let busy = false;
    const tick = async () => {
      const bridge = getEsp32Bridge(boardId);
      const addr = memAddrRef.current;
      if (stop || busy || !bridge || !bridge.connected || addr === null) return;
      busy = true;
      try {
        const b = await bridge.requestMemory(addr, MEM_BYTES);
        if (stop) return;
        setMemError('');
        const shown = memShown.current;
        setMemPrev(shown && shown.addr === addr ? shown.bytes : null);
        memShown.current = { addr, bytes: b };
        setMem(b);
      } catch (e) {
        if (!stop) setMemError(`Live read refused: ${e instanceof Error ? e.message : e}`);
      } finally {
        busy = false;
      }
    };
    const id = setInterval(() => void tick(), 500);
    void tick();
    return () => { stop = true; clearInterval(id); };
  }, [state, memAddr, boardId]);

  const refreshWatches = async (client: Esp32DebugClient) => {
    const list = watchesRef.current;
    if (list.length === 0) return;
    const next: Watch[] = [];
    for (const w of list) {
      try {
        const v = await client.readMemory(w.addr, w.len);
        next.push({ ...w, value: v, changed: !!w.value && bytesHex(w.value) !== bytesHex(v) });
      } catch {
        next.push(w);
      }
    }
    setWatches(next);
  };

  const refreshRegisters = async () => {
    const client = clientRef.current;
    if (!client) return;
    try {
      const r = await client.readRegisters();
      const prev = prevRegs.current;
      const ch = new Set<number>();
      if (prev.length === r.length) r.forEach((v, i) => { if (v !== prev[i]) ch.add(i); });
      prevRegs.current = r;
      setChangedRegs(ch);
      setRegs(r);
      setPc(r[rspPcIndex(riscv)] ?? null);
      if (!riscv) {
        const bt = await xtensaBacktrace(r, { readMemory: (a, n) => client.readMemory(a, n) });
        setFrames(bt.frames);
        setBtNote(bt.note);
      } else {
        setFrames([]);
        setBtNote('');
      }
      await refreshWatches(client);
      await refreshMemory(client);
    } catch {
      /* socket dropped; onclose reports */
    }
  };

  /** Removals asked for while the guest ran: the stub only listens at a stop,
   * so they are sent at the next one (and never re-applied from the lists). */
  const pendingBpRemovals = useRef<number[]>([]);
  const pendingWatchRemovals = useRef<{ kind: WatchKind; addr: number; len: number }[]>([]);

  const flushRemovals = async () => {
    const client = clientRef.current;
    if (!client) return;
    const bps = pendingBpRemovals.current.splice(0);
    const ws = pendingWatchRemovals.current.splice(0);
    for (const a of bps) {
      try {
        await client.removeBreakpoint(a);
      } catch (e) {
        setError(`Breakpoint removal refused: ${e instanceof Error ? e.message : e}`);
      }
    }
    for (const w of ws) {
      try {
        await client.removeWatchpoint(w.kind, w.addr, w.len);
      } catch (e) {
        setError(`Watch removal refused: ${e instanceof Error ? e.message : e}`);
      }
    }
  };

  const applyBreakpoints = async () => {
    const client = clientRef.current;
    if (!client) return;
    for (const bp of useDebugStore.getState().breakpoints) {
      try {
        await client.addBreakpoint(bp.addr);
      } catch (e) {
        setError(`Breakpoint ${bp.label} refused: ${e instanceof Error ? e.message : e}`);
      }
    }
    for (const w of watchesRef.current) {
      try {
        await client.addWatchpoint(w.kind, w.addr, w.len);
      } catch (e) {
        setError(`Watch ${w.label} refused: ${e instanceof Error ? e.message : e}`);
      }
    }
    try {
      setCores(await client.listCores());
    } catch {
      /* optional */
    }
  };

  const connect = () => {
    setError(null);
    const bridge = getEsp32Bridge(boardId);
    if (!bridge) {
      setError('The board is not initialized yet. Run it once, then connect.');
      return;
    }
    const base = apiBase();
    const wsProtocol = base.startsWith('https') ? 'wss:' : 'ws:';
    const url =
      base.replace(/^https?:/, wsProtocol) +
      `/simulation/esp32-debug/${encodeURIComponent(bridge.clientId)}`;
    pendingBpRemovals.current = [];
    pendingWatchRemovals.current = [];
    const client = new Esp32DebugClient({
      onState: (s) => {
        setState(s);
        if (s === 'running' || s === 'stopped') {
          retriesLeft.current = CONNECT_RETRIES;
        }
        if (s === 'running') {
          // The register readout only refreshes at a stop; keep no stale PC
          // (from the halted start) on screen while the guest runs.
          setPc(null);
          setRegs([]);
          setFrames([]);
          setStopInfo(null);
        }
        if (s === 'stopped') {
          void (async () => {
            await flushRemovals();
            await applyBreakpoints();
            await refreshRegisters();
            // The guest started halted only so this session has a stopped
            // state (see header): continue right into the firmware — ONCE.
            // Later stops (pause, breakpoint) must stay stopped.
            if (!autoContinued.current) {
              autoContinued.current = true;
              try {
                await clientRef.current?.resume();
              } catch {
                /* user paused in the meantime */
              }
            }
          })();
        }
      },
      onStop: (info) => {
        setStopInfo(info);
        void refreshRegisters();
      },
      onError: (m) => {
        // The worker registers before its gdbstub listens, so a fast
        // first Connect can land before the stub is up. Retry that one
        // failure a couple of times instead of making the user click again.
        if (m.includes('Could not reach the simulator debugger') && retriesLeft.current > 0) {
          retriesLeft.current -= 1;
          setState('disconnected');
          window.setTimeout(() => connectRef.current?.(), 1000);
          return;
        }
        setError(m);
      },
    });
    clientRef.current = client;
    client.connect(url);
  };
  const connectRef = useRef(connect);
  useEffect(() => {
    connectRef.current = connect;
  });

  const enableDebug = () => {
    const bridge = getEsp32Bridge(boardId);
    if (!bridge) {
      setError('The board is not initialized yet. Place and Run it once first.');
      return;
    }
    bridge.debugRequested = true;
    bridge.debugHalt = true;
    setArmed(true);
  };

  useEffect(
    () => () => {
      clientRef.current?.disconnect();
      clientRef.current = null;
    },
    [],
  );

  const resolveBpInput = (): { addr: number; label: string } | null => {
    const q = bpInput.trim();
    if (!q) return null;
    if (/^0x[0-9a-fA-F]+$/.test(q)) return { addr: parseInt(q, 16), label: q };
    const fn = symbols.find((s) => s.name === q);
    if (fn) return { addr: fn.addr, label: fn.name };
    return null;
  };

  const watchLabelFor = (addr: number): string =>
    watches.find((w) => addr >= w.addr && addr < w.addr + w.len)?.label ?? hex(addr);

  const named = !riscv && regs.length >= 74 ? xtensaNamedRegisters(regs) : null;
  const fmtVal = (v: number) =>
    regFmt === 'dec' ? String(v) : regFmt === 'bin' ? `0b${(v >>> 0).toString(2).padStart(32, '0')}` : hex(v);
  const symAt = (a: number) => {
    const f = functionAt(symbols, a);
    return f ? `${f.name}${a > f.addr ? `+0x${(a - f.addr).toString(16)}` : ''}` : '';
  };

  const addWatch = async () => {
    const r = resolveAddress(watchInput, symbols, dataSymbols);
    if (!r) {
      setError('Watch: use a variable name, name+offset, or an address like 0x3fc95888.');
      return;
    }
    const len = Math.min(8, Math.max(1, r.size ?? 4));
    const w: Watch = { id: nextWatchId.current++, label: r.label, addr: r.addr, len, kind: watchKind };
    const client = clientRef.current;
    if (client && state === 'stopped') {
      try {
        await client.addWatchpoint(w.kind, w.addr, w.len);
        w.value = await client.readMemory(w.addr, w.len);
      } catch (e) {
        setError(`Watch refused: ${e instanceof Error ? e.message : e}`);
        return;
      }
    }
    setError(null);
    setWatches((l) => [...l, w]);
    setWatchInput('');
  };

  const removeWatch = (w: Watch) => {
    if (clientRef.current && state === 'stopped') void clientRef.current.removeWatchpoint(w.kind, w.addr, w.len);
    else if (clientRef.current) pendingWatchRemovals.current.push({ kind: w.kind, addr: w.addr, len: w.len });
    setWatches((l) => l.filter((x) => x.id !== w.id));
  };

  const showMemory = () => {
    const r = resolveAddress(memInput, symbols, dataSymbols);
    if (!r) {
      setMemError('Use a name, name+offset, or an address like 0x3fc95888.');
      return;
    }
    memShown.current = null;
    setMemAddr(r.addr);
    memAddrRef.current = r.addr;
    setMemError('');
    if (clientRef.current && state === 'stopped') void refreshMemory(clientRef.current);
  };

  const memRows = mem && memAddr !== null ? hexdumpRows(mem, memAddr, memPrev) : [];

  const visibleRegs = showAllRegs ? regs : regs.slice(0, 33);

  return (
    <div className="esp32-debug-panel">
      <div className="esp32-debug-header">
        <span className="esp32-debug-title">Debugger</span>
        <span className={`esp32-debug-state esp32-debug-state-${state}`}>{state}</span>
        <button className="esp32-debug-close" onClick={onClose} title="Close panel">
          ×
        </button>
      </div>

      {error && <div className="esp32-debug-error">{error}</div>}

      <div className="esp32-debug-row">
        {!armed && state === 'disconnected' && (
          <button onClick={enableDebug}>Enable debugging</button>
        )}
        {armed && state === 'disconnected' && (
          <>
            <span className="esp32-debug-hint">
              Armed — press Run (the board restarts halted at reset), then
            </span>
            <button onClick={connect}>Connect</button>
          </>
        )}
        {state === 'stopped' && (
          <>
            <button onClick={() => void clientRef.current?.resume(pc ?? undefined)}>Continue</button>
            <button onClick={() => void clientRef.current?.step(pc ?? undefined)}>Step</button>
          </>
        )}
        {state === 'running' && <button onClick={() => clientRef.current?.pause()}>Pause</button>}
        {state !== 'disconnected' && (
          <button
            onClick={() => {
              clientRef.current?.disconnect();
              clientRef.current = null;
            }}
          >
            Disconnect
          </button>
        )}
      </div>

      <div className="esp32-debug-row esp32-debug-pc">
        <span>PC {pc !== null ? hex(pc) : '—'}</span>
        <span className="esp32-debug-fn">{fnAtPc ? fnAtPc.name : symbols.length ? '(unknown function)' : ''}</span>
        {state === 'stopped' && stopInfo && (
          <span className="esp32-debug-reason">
            {stopInfo.watch
              ? `stopped before a ${stopInfo.watch.kind} of ${watchLabelFor(stopInfo.watch.addr)}`
              : stopInfo.signal === 2
                ? 'paused'
                : 'breakpoint / step'}
          </span>
        )}
        {state === 'stopped' && cores.length > 1 && (
          <select
            value={core}
            onChange={(e) => {
              const n = Number(e.target.value);
              setCore(n);
              void clientRef.current?.selectCore(n).then(refreshRegisters);
            }}
            title="Which CPU core the registers, backtrace and Step act on"
          >
            {cores.map((c) => <option key={c} value={c}>CPU{c - 1}</option>)}
          </select>
        )}
      </div>

      <div className="esp32-debug-section">
        <div className="esp32-debug-subtitle">Breakpoints</div>
        <div className="esp32-debug-row">
          <input
            list="esp32-debug-symbols"
            value={bpInput}
            onChange={(e) => setBpInput(e.target.value)}
            placeholder="function name or 0x…"
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              const r = resolveBpInput();
              if (r) {
                addBreakpoint(r);
                setBpInput('');
                if (state === 'stopped') void clientRef.current?.addBreakpoint(r.addr);
              }
            }}
          />
          <button
            onClick={() => {
              const r = resolveBpInput();
              if (r) {
                addBreakpoint(r);
                setBpInput('');
                if (state === 'stopped') void clientRef.current?.addBreakpoint(r.addr);
              }
            }}
          >
            Add
          </button>
          <datalist id="esp32-debug-symbols">
            {filterSymbols(symbols, bpInput, 60).map((s) => (
              <option key={s.name} value={s.name} />
            ))}
          </datalist>
        </div>
        {breakpoints.map((bp) => (
          <div key={bp.addr} className="esp32-debug-row esp32-debug-bp">
            <span className="esp32-debug-bp-label">{bp.label}</span>
            <span className="esp32-debug-bp-addr">{hex(bp.addr)}</span>
            <button
              onClick={() => {
                removeBreakpoint(bp.addr);
                if (state === 'stopped') void clientRef.current?.removeBreakpoint(bp.addr);
                else if (clientRef.current) pendingBpRemovals.current.push(bp.addr);
              }}
            >
              ×
            </button>
          </div>
        ))}
      </div>

      {state === 'stopped' && frames.length > 0 && (
        <div className="esp32-debug-section">
          <div className="esp32-debug-subtitle">Call stack</div>
          {frames.map((f, i) => (
            <div key={i} className="esp32-debug-row esp32-debug-frame">
              <span className="esp32-debug-frame-n">#{i}</span>
              <span className="esp32-debug-frame-fn">{symAt(f.pc) || '(unknown)'}</span>
              <span className="esp32-debug-bp-addr">{hex(f.pc)}</span>
            </div>
          ))}
          {btNote && btNote !== 'end of stack' && <div className="esp32-debug-hint">{btNote}</div>}
        </div>
      )}

      {state === 'stopped' && regs.length > 0 && (
        <div className="esp32-debug-section">
          <div className="esp32-debug-subtitle">
            Registers{' '}
            <button
              className="esp32-debug-link"
              title="Cycle hex, decimal and binary"
              onClick={() => setRegFmt((f) => (f === 'hex' ? 'dec' : f === 'dec' ? 'bin' : 'hex'))}
            >
              {regFmt === 'hex' ? 'show decimal' : regFmt === 'dec' ? 'show binary' : 'show hex'}
            </button>{' '}
            <button className="esp32-debug-link" onClick={() => setShowAllRegs((v) => !v)}>
              {showAllRegs ? 'show fewer' : `show all ${regs.length}`}
            </button>
          </div>
          <div className="esp32-debug-regs">
            {named
              ? named
                  .filter((r) => showAllRegs || r.group !== 'other')
                  .map((r) => (
                    <span key={r.name} className={`esp32-debug-reg${changedRegs.has(r.index) ? ' esp32-debug-changed' : ''}`}>
                      {r.name}={fmtVal(r.value)}
                    </span>
                  ))
              : visibleRegs.map((v, i) => (
                  <span key={i} className={`esp32-debug-reg${changedRegs.has(i) ? ' esp32-debug-changed' : ''}`}>
                    {rspRegisterName(i, riscv)}={fmtVal(v)}
                  </span>
                ))}
          </div>
          <div className="esp32-debug-hint">Highlighted: changed since the previous stop.</div>
        </div>
      )}

      <div className="esp32-debug-section">
        <div className="esp32-debug-subtitle">Watch (stops the guest when it touches the variable)</div>
        <div className="esp32-debug-row">
          <input
            list="esp32-debug-data-symbols"
            value={watchInput}
            onChange={(e) => setWatchInput(e.target.value)}
            placeholder="variable name or 0x…"
            onKeyDown={(e) => { if (e.key === 'Enter') void addWatch(); }}
          />
          <select value={watchKind} onChange={(e) => setWatchKind(e.target.value as WatchKind)}>
            <option value="write">on write</option>
            <option value="read">on read</option>
            <option value="access">on any access</option>
          </select>
          <button onClick={() => void addWatch()}>Watch</button>
          <datalist id="esp32-debug-data-symbols">
            {filterSymbols(dataSymbols, watchInput, 60).map((s) => (
              <option key={s.name} value={s.name} />
            ))}
          </datalist>
        </div>
        {watches.map((w) => (
          <div key={w.id} className="esp32-debug-row esp32-debug-bp">
            <span className="esp32-debug-bp-label">{w.label}</span>
            <span className="esp32-debug-bp-addr">{hex(w.addr)} {w.kind}</span>
            <span className={`esp32-debug-reg${w.changed ? ' esp32-debug-changed' : ''}`}>
              {w.value ? '0x' + bytesHex(w.value) : '—'}
            </span>
            <button onClick={() => removeWatch(w)}>×</button>
          </div>
        ))}
      </div>

      <div className="esp32-debug-section">
        <div className="esp32-debug-subtitle">Memory</div>
        <div className="esp32-debug-row">
          <input
            list="esp32-debug-data-symbols"
            value={memInput}
            onChange={(e) => setMemInput(e.target.value)}
            placeholder="address, variable or function"
            onKeyDown={(e) => { if (e.key === 'Enter') showMemory(); }}
          />
          <button onClick={showMemory}>Show</button>
          {memAddr !== null && (
            <>
              <button onClick={() => { const a = ((memAddr - MEM_BYTES) >>> 0); setMemAddr(a); memAddrRef.current = a; setMemInput(hex(a)); if (clientRef.current) void refreshMemory(clientRef.current); }}>◀</button>
              <button onClick={() => { const a = ((memAddr + MEM_BYTES) >>> 0); setMemAddr(a); memAddrRef.current = a; setMemInput(hex(a)); if (clientRef.current) void refreshMemory(clientRef.current); }}>▶</button>
            </>
          )}
        </div>
        {memError && <div className="esp32-debug-error">{memError}</div>}
        {state !== 'stopped' && memAddr !== null && <div className="esp32-debug-hint">Live: read from the running guest twice a second, no halt.</div>}
        {memRows.length > 0 && (
          <div className="esp32-debug-hexdump">
            {memRows.map((r) => (
              <div key={r.addr} className="esp32-debug-hexrow">
                <span className="esp32-debug-hexaddr">{r.addr.toString(16).padStart(8, '0')}</span>
                <span className="esp32-debug-hexbytes">
                  {r.bytes.map((b, i) => (
                    <span key={i} className={r.changed[i] ? 'esp32-debug-changed' : undefined}>
                      {b.toString(16).padStart(2, '0')}{' '}
                    </span>
                  ))}
                </span>
                <span className="esp32-debug-hexascii">{r.ascii}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <Esp32LiveSections boardId={boardId} />

      <div className="esp32-debug-footer">
        {symbols.length > 0
          ? `${symbols.length} functions (${symbolsSource === 'compile' ? 'from the build' : 'from the uploaded ELF'}). `
          : 'No symbols: breakpoints by address only. '}
        Instruction-level step. No source lines or local variables. Flash reads are exact only after the guest sets up its cache.
      </div>
    </div>
  );
}
