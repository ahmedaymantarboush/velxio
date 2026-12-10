/**
 * Pinout dock tab: the board's pads in the order the board is printed in, each
 * with the function its pin table reports and what it is wired to right now.
 *
 * Why a tab and not the canvas overlay: the overlay can show where a pad is,
 * this can say what the pad is (UART0 TX, SPI2 MISO) and what it is doing, which
 * is the question someone asks when a sketch's Serial1 goes nowhere.
 *
 * Three states, kept apart on purpose. A pad with nothing on it gets a dash. A
 * pad wired to a part or a board names it. A pad wired to an endpoint that
 * resolves to neither says what that endpoint literally is, because "wired to
 * nothing" and "wired to something I could not name" are different facts and
 * the second one is a bug worth seeing.
 */
import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSimulatorStore } from '../../store/useSimulatorStore';
import { usePinoutStore } from '../../store/usePinoutStore';
import { boardPads, fallbackPadsForBoardKind } from '../../simulation/boardPads';
import { functionsOfPin } from '../../simulation/buses/pinFunctions';
import { pinoutRows } from '../../utils/pinoutRows';
import './PinoutPanel.css';

export const PinoutPanel: React.FC = () => {
  const { t } = useTranslation();
  const boards = useSimulatorStore((s) => s.boards);
  const components = useSimulatorStore((s) => s.components);
  const wires = useSimulatorStore((s) => s.wires);
  const activeBoardId = useSimulatorStore((s) => s.activeBoardId);
  const boardId = usePinoutStore((s) => s.boardId);
  const setBoardId = usePinoutStore((s) => s.setBoardId);

  const board =
    boards.find((b) => b.id === boardId) ??
    boards.find((b) => b.id === activeBoardId) ??
    boards[0];

  const rows = useMemo(() => {
    if (!board) return [];
    const mounted = boardPads(board.id, board.boardKind);
    const pads = mounted.length > 0 ? mounted : fallbackPadsForBoardKind(board.boardKind);
    return pinoutRows({
      boardId: board.id,
      pads,
      functionsFor: (pin) => functionsOfPin(board.boardKind, pin),
      components,
      boards,
      wires,
    });
  }, [board, components, boards, wires]);

  if (!board) {
    return (
      <div className="pinout-panel pinout-empty">
        {t('editor.pinout.noBoard', 'No board on the canvas yet.')}
      </div>
    );
  }

  const wired = rows.filter((r) => r.targets.length > 0).length;
  const withFunction = rows.filter((r) => r.functions.length > 0).length;

  return (
    <div className="pinout-panel">
      <div className="pinout-header">
        <span className="pinout-title">{t('editor.pinout.title', 'Pinout')}</span>
        {boards.length > 1 ? (
          <select
            className="pinout-board"
            value={board.id}
            onChange={(e) => setBoardId(e.target.value)}
            aria-label={t('editor.pinout.board', 'Board')}
          >
            {boards.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name?.trim() || b.boardKind}
              </option>
            ))}
          </select>
        ) : (
          <span className="pinout-board-name">{board.name?.trim() || board.boardKind}</span>
        )}
        <span className="pinout-counts">
          {t('editor.pinout.counts', '{{total}} pads, {{wired}} wired, {{withFunction}} with a bus function', {
            total: rows.length,
            wired,
            withFunction,
          })}
        </span>
      </div>

      <div className="pinout-scroll">
        <table className="pinout-table">
          <thead>
            <tr>
              <th>{t('editor.pinout.pad', 'Pad')}</th>
              <th>{t('editor.pinout.pin', 'Pin')}</th>
              <th>{t('editor.pinout.function', 'Function')}</th>
              <th>{t('editor.pinout.wiredTo', 'Wired to')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.pin} data-testid={`pinout-row-${row.label}`} data-wired={row.targets.length > 0 ? 'yes' : 'no'}>
                <td className="pinout-pad">{row.label}</td>
                <td className="pinout-pin">{row.pin}</td>
                <td className="pinout-function">
                  {row.functions.length === 0 ? (
                    <span className="pinout-none">—</span>
                  ) : (
                    row.functions.join(', ')
                  )}
                </td>
                <td className="pinout-wired">
                  {row.targets.length === 0 ? (
                    <span className="pinout-none">—</span>
                  ) : (
                    row.targets.map((target, i) => (
                      <span
                        key={`${target.kind}-${i}`}
                        className={
                          target.kind === 'unknown' ? 'pinout-target pinout-target-unknown' : 'pinout-target'
                        }
                        title={
                          target.kind === 'unknown'
                            ? t(
                                'editor.pinout.unknownHint',
                                'This wire names an endpoint that is not a part or a board in the circuit.',
                              )
                            : undefined
                        }
                      >
                        {target.text}
                      </span>
                    ))
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="pinout-legend">
        {t(
          'editor.pinout.legend',
          'A dash means nothing is on that pad. A highlighted name is a wire whose far end is not a part or a board.',
        )}
      </div>
    </div>
  );
};
