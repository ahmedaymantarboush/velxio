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
import { Esp32DebugClient, type DebugState } from '../../simulation/Esp32DebugClient';
import { apiBase } from '../../simulation/Esp32Bridge';
import { getEsp32Bridge } from '../../store/useSimulatorStore';
import { useDebugStore } from '../../store/useDebugStore';
import { rspPcIndex, rspRegisterName } from '../../utils/esp32DebugKinds';
import { functionAt, type ElfFunction } from '../../utils/elfSymbols';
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

export function Esp32DebugPanel({ boardId, riscv = false, onClose }: Props) {
  const symbols = useDebugStore((s) => s.symbols);
  const symbolsSource = useDebugStore((s) => s.symbolsSource);
  const breakpoints = useDebugStore((s) => s.breakpoints);
  const addBreakpoint = useDebugStore((s) => s.addBreakpoint);
  const removeBreakpoint = useDebugStore((s) => s.removeBreakpoint);

  const [state, setState] = useState<DebugState>('disconnected');
  const [error, setError] = useState<string | null>(null);
  const [pc, setPc] = useState<number | null>(null);
  const [regs, setRegs] = useState<number[]>([]);
  const [showAllRegs, setShowAllRegs] = useState(false);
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

  const refreshRegisters = async () => {
    const client = clientRef.current;
    if (!client) return;
    try {
      const r = await client.readRegisters();
      setRegs(r);
      setPc(r[rspPcIndex(riscv)] ?? null);
    } catch {
      /* socket dropped; onclose reports */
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
        }
        if (s === 'stopped') {
          void (async () => {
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
      onStop: () => {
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
            <button onClick={() => void clientRef.current?.resume()}>Continue</button>
            <button onClick={() => void clientRef.current?.step()}>Step</button>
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
            {symbols.slice(0, 400).map((s) => (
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
              }}
            >
              ×
            </button>
          </div>
        ))}
      </div>

      {state === 'stopped' && regs.length > 0 && (
        <div className="esp32-debug-section">
          <div className="esp32-debug-subtitle">
            Registers (raw, QEMU numbering){' '}
            <button className="esp32-debug-link" onClick={() => setShowAllRegs((v) => !v)}>
              {showAllRegs ? 'show fewer' : `show all ${regs.length}`}
            </button>
          </div>
          <div className="esp32-debug-regs">
            {visibleRegs.map((v, i) => (
              <span key={i} className="esp32-debug-reg">
                {rspRegisterName(i, riscv)}={hex(v)}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="esp32-debug-footer">
        {symbols.length > 0
          ? `${symbols.length} functions (${symbolsSource === 'compile' ? 'from the build' : 'from the uploaded ELF'}). `
          : 'No symbols: breakpoints by address only. '}
        Instruction-level step; registers are raw; CPU0 only.
      </div>
    </div>
  );
}
