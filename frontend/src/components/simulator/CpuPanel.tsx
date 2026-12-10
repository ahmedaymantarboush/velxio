/**
 * CPU panel: the state of every board's core, side by side.
 *
 * Circuit Studio has this as a bottom-dock CPU tab: one card per board with PC
 * and SP, readable while the sketch runs. Velxio's debugger only shows
 * registers inside a connected GDB session on an ESP32, so an AVR or RP2040
 * sketch had no way to say where it was. This reads each engine directly:
 *
 *   avr8js     PC, SP (SPL/SPH at 0x5D/0x5E), cycles, clock
 *   rp2040js   core 0's PC, SP and cycles, plus clk_sys
 *   QEMU ESP32 guest clock and instruction count over the simulation socket
 *
 * Anything an engine cannot report is a dash, never a zero: a fabricated 0x0
 * PC reads like a crash.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  boardCpuSnapshot,
  getBoardSimulator,
  getEsp32Bridge,
  useSimulatorStore,
  type BoardCpuSnapshot,
} from '../../store/useSimulatorStore';
import { boardDisplayName } from '../../types/board';
import { cpuStateLabel, formatCount, formatGuestTime, formatHex, formatMhz } from '../../utils/cpuFormat';
import './CpuPanel.css';

const POLL_MS = 500;

interface PerfRow {
  guestNs: number;
  cpuMhz: number;
  insns?: number;
}

interface Row {
  boardId: string;
  name: string;
  engine: string;
  hasEngine: boolean;
  running: boolean;
  snapshot: BoardCpuSnapshot | null;
  perf: PerfRow | null;
}

export const CpuPanel: React.FC = () => {
  const { t } = useTranslation();
  const boards = useSimulatorStore((s) => s.boards);
  const activeBoardId = useSimulatorStore((s) => s.activeBoardId);
  const [perf, setPerf] = useState<Record<string, PerfRow>>({});
  const [tick, setTick] = useState(0);

  // The guest clock is only reachable through the bridge, and only answers
  // while the guest runs, so it is polled separately from the synchronous
  // register read.
  useEffect(() => {
    let stopped = false;
    const poll = async () => {
      const next: Record<string, PerfRow> = {};
      await Promise.all(
        boards.map(async (board) => {
          const bridge = getEsp32Bridge(board.id);
          if (!bridge || !bridge.connected) return;
          try {
            const p = await bridge.requestPerf();
            next[board.id] = { guestNs: p.guestNs, cpuMhz: p.cpuMhz, insns: p.insns };
          } catch {
            // A guest that cannot answer is shown as a dash.
          }
        }),
      );
      if (!stopped) setPerf(next);
    };
    void poll();
    const id = setInterval(() => {
      void poll();
      setTick((v) => v + 1);
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [boards]);

  const rows = useMemo<Row[]>(
    () =>
      boards.map((board) => {
        const sim = getBoardSimulator(board.id) as { constructor?: { name?: string } } | undefined;
        return {
          boardId: board.id,
          name: boardDisplayName(board),
          engine: sim?.constructor?.name ?? '—',
          hasEngine: !!sim,
          running: !!board.running,
          snapshot: boardCpuSnapshot(board.id),
          perf: perf[board.id] ?? null,
        };
        // `tick` is the poll clock: it re-reads the engines that have no
        // subscription of their own.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }),
    [boards, perf, tick],
  );

  if (rows.length === 0) {
    return (
      <div className="cpu-panel cpu-panel-empty">
        {t('editor.cpu.empty', 'Run a board to see its CPU state here.')}
      </div>
    );
  }

  return (
    <div className="cpu-panel">
      <div className="cpu-panel-title">{t('editor.cpu.title', 'CPU')}</div>
      <div className="cpu-panel-scroll">
        <table className="cpu-table">
          <thead>
            <tr>
              <th>{t('editor.cpu.board', 'Board')}</th>
              <th>{t('editor.cpu.engine', 'Engine')}</th>
              <th>{t('editor.cpu.state', 'State')}</th>
              <th>{t('editor.cpu.pc', 'PC')}</th>
              <th>{t('editor.cpu.sp', 'SP')}</th>
              <th>{t('editor.cpu.cycles', 'Cycles')}</th>
              <th>{t('editor.cpu.clock', 'Clock')}</th>
              <th>{t('editor.cpu.guestTime', 'Guest time')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.boardId} className={row.boardId === activeBoardId ? 'cpu-row-active' : ''}>
                <td>{row.name}</td>
                <td className="cpu-mono cpu-muted">{row.engine}</td>
                <td>
                  {(() => {
                    const label = cpuStateLabel(row.hasEngine, row.running);
                    if (label === 'no-engine') {
                      return (
                        <span className="cpu-state" title={t('editor.cpu.noEngineTitle', 'No engine is registered for this board, so there is nothing to read')}>
                          {t('editor.cpu.noEngine', 'No engine')}
                        </span>
                      );
                    }
                    return (
                      <span className={`cpu-state ${label === 'running' ? 'cpu-state-running' : ''}`}>
                        {label === 'running' ? t('editor.cpu.running', 'Running') : t('editor.cpu.stopped', 'Stopped')}
                      </span>
                    );
                  })()}
                </td>
                <td className="cpu-mono">{formatHex(row.snapshot?.pc)}</td>
                <td className="cpu-mono">{formatHex(row.snapshot?.sp, 4)}</td>
                <td className="cpu-mono">{formatCount(row.snapshot?.cycles)}</td>
                <td className="cpu-mono">
                  {row.snapshot ? formatMhz(row.snapshot.clockHz) : row.perf ? `${row.perf.cpuMhz} MHz` : '—'}
                </td>
                <td className="cpu-mono">{row.perf ? formatGuestTime(row.perf.guestNs) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="cpu-panel-hint">
        {t(
          'editor.cpu.hint',
          'Read live from the running engine. ESP32 registers, call stack and stepping are in the Debugger panel.',
        )}
      </div>
    </div>
  );
};
