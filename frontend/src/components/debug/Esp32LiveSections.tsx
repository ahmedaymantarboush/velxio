/**
 * Live sections of the ESP32 debug panel: the FreeRTOS task list and the
 * guest clock / instruction count. Both read the RUNNING guest through the
 * simulation socket (Esp32Bridge.requestMemory / requestPerf): no gdb session,
 * no halt, so they work whether or not debugging was armed.
 */
import { useEffect, useRef, useState } from 'react';
import { getEsp32Bridge } from '../../store/useSimulatorStore';
import { useDebugStore } from '../../store/useDebugStore';
import { readFreertosTasks, type FreertosResult } from '../../utils/freertosTasks';

const TASK_POLL_MS = 1000;
const PERF_POLL_MS = 1000;

interface PerfView {
  cycles: number;
  insns?: number;
  guestMs: number;
  /** Cycles per wall second over the last poll, from the guest clock. */
  cps?: number;
  /** Retired instructions per wall second, only when the run counts them. */
  ips?: number;
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

export function Esp32LiveSections({ boardId }: { boardId: string }) {
  const dataSymbols = useDebugStore((s) => s.dataSymbols);
  const [tasks, setTasks] = useState<FreertosResult | null>(null);
  const [tasksError, setTasksError] = useState('');
  const [perf, setPerf] = useState<PerfView | null>(null);
  const [perfError, setPerfError] = useState('');
  const last = useRef<{ wall: number; cycles: number; insns?: number } | null>(null);

  useEffect(() => {
    let stop = false;
    let busy = false;
    const tick = async () => {
      const bridge = getEsp32Bridge(boardId);
      if (stop || busy || !bridge || !bridge.connected) return;
      busy = true;
      try {
        setTasks(await readFreertosTasks(dataSymbols, (a, n) => bridge.requestMemory(a, n)));
        setTasksError('');
      } catch (e) {
        setTasksError(e instanceof Error ? e.message : String(e));
      } finally {
        busy = false;
      }
    };
    const id = setInterval(() => void tick(), TASK_POLL_MS);
    void tick();
    return () => { stop = true; clearInterval(id); };
  }, [boardId, dataSymbols]);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const bridge = getEsp32Bridge(boardId);
      if (stop || !bridge || !bridge.connected) return;
      try {
        const p = await bridge.requestPerf();
        const wall = performance.now();
        const cycles = (p.guestNs * p.cpuMhz) / 1000;
        const prev = last.current;
        const dt = prev ? (wall - prev.wall) / 1000 : 0;
        const view: PerfView = { cycles, insns: p.insns, guestMs: p.guestNs / 1e6 };
        if (prev && dt > 0 && cycles >= prev.cycles) view.cps = (cycles - prev.cycles) / dt;
        if (prev && dt > 0 && p.insns !== undefined && prev.insns !== undefined && p.insns >= prev.insns) {
          view.ips = (p.insns - prev.insns) / dt;
        }
        last.current = { wall, cycles, insns: p.insns };
        setPerf(view);
        setPerfError('');
      } catch (e) {
        setPerfError(e instanceof Error ? e.message : String(e));
      }
    };
    const id = setInterval(() => void tick(), PERF_POLL_MS);
    void tick();
    return () => { stop = true; clearInterval(id); };
  }, [boardId]);

  return (
    <>
      <div className="esp32-debug-section" data-testid="esp32-live-clock">
        <div className="esp32-debug-subtitle">Clock (live)</div>
        {perf ? (
          <div className="esp32-debug-hint">
            <div>Guest time {fmt(perf.guestMs)} ms, about {fmt(perf.cycles)} cycles at the chip clock.</div>
            {perf.cps !== undefined && <div>{(perf.cps / 1e6).toFixed(1)} M guest cycles per wall second (guest time follows wall time here, so this is the clock, not an instruction rate).</div>}
            {perf.insns !== undefined
              ? <div>Retired instructions {fmt(perf.insns)}{perf.ips !== undefined ? `, ${(perf.ips / 1e6).toFixed(1)} M per wall second` : ''}.</div>
              : <div>Instruction count: not available. QEMU counts instructions only when the run uses -icount (set VELXIO_ICOUNT_SHIFT); this run does not, and no number is made up.</div>}
          </div>
        ) : (
          <div className="esp32-debug-hint">{perfError || 'Waiting for the board to run.'}</div>
        )}
      </div>

      <div className="esp32-debug-section" data-testid="esp32-live-tasks">
        <div className="esp32-debug-subtitle">FreeRTOS tasks (live, guest keeps running)</div>
        {dataSymbols.length === 0 && (
          <div className="esp32-debug-hint">Needs the program's symbols: build in the app, or upload the ELF with the firmware.</div>
        )}
        {tasksError && <div className="esp32-debug-error">{tasksError}</div>}
        {tasks && tasks.notes.map((n, i) => <div key={i} className="esp32-debug-hint">{n}</div>)}
        {tasks && tasks.tasks.map((t) => (
          <div key={t.tcb} className="esp32-debug-row esp32-debug-bp">
            <span className="esp32-debug-bp-label">{t.name}</span>
            <span className="esp32-debug-bp-addr">{t.state}{t.core !== undefined ? ` on CPU${t.core}` : ''}</span>
            <span className="esp32-debug-reg">prio {t.priority}</span>
          </div>
        ))}
      </div>
    </>
  );
}
