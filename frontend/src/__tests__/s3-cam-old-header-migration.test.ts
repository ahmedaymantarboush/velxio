// @vitest-environment jsdom
/**
 * A project saved against the old 2x10 ESP32-S3-CAM header must load on the
 * 2x8 board without wires to pads that no longer exist.
 */
import { describe, it, expect } from 'vitest';
import { migrateBoardPadWires, describePadMigration } from '../utils/boardPadMigration';
import { useSimulatorStore } from '../store/useSimulatorStore';
import { useMessageDialogStore } from '../store/useMessageDialogStore';
import { ESP32_S3_CAM_LEFT, ESP32_S3_CAM_RIGHT } from '../data/esp32S3CamHeader';
import type { Wire } from '../types/wire';

const wire = (id: string, comp: string, pin: string, other = 'led0'): Wire => ({
  id,
  start: { componentId: comp, pinName: pin, x: 0, y: 0 },
  end: { componentId: other, pinName: 'A', x: 0, y: 0 },
  waypoints: [],
  color: '#fff',
});
const boards = [{ id: 'cam', boardKind: 'esp32-s3-cam' }];
const REMOVED = ['4', '5', '6', '6.1', '7', '10', '42', '48'];

describe('S3-CAM old header migration', () => {
  it('every dropped pad really is absent from the current header', () => {
    const now = new Set<string>([...ESP32_S3_CAM_LEFT, ...ESP32_S3_CAM_RIGHT]);
    for (const p of [...REMOVED, '3V3.1']) expect(now.has(p)).toBe(false);
  });

  it('drops wires on removed pads, remaps 3V3.1, keeps the rest untouched', () => {
    const ws = [
      ...REMOVED.map((p) => wire('w' + p, 'cam', p)),
      wire('wp', 'cam', '3V3.1'),
      wire('ok0', 'cam', '0'),
      wire('okg', 'cam', 'GND'),
      wire('ok38', 'cam', '38'),
    ];
    const r = migrateBoardPadWires(boards, ws);
    expect(r.dropped.map((d) => d.pad).sort()).toEqual([...REMOVED].sort());
    expect(r.remapped).toEqual([{ wireId: 'wp', from: '3V3.1', to: '3V3', boardId: 'cam' }]);
    expect(r.wires.map((w) => w.id)).toEqual(['wp', 'ok0', 'okg', 'ok38']);
    expect(r.wires[0].start.pinName).toBe('3V3');
    expect(describePadMigration(r)).toContain('8 wires were removed');
  });

  it('handles the board being the END of the wire', () => {
    const w: Wire = { ...wire('x', 'led0', 'A'), end: { componentId: 'cam', pinName: '48', x: 0, y: 0 } };
    const r = migrateBoardPadWires(boards, [w]);
    expect(r.wires).toEqual([]);
    expect(r.dropped).toHaveLength(1);
  });

  it('does nothing to other boards, to pads with the same name on other boards, or to clean projects', () => {
    const ws = [wire('a', 'uno', '4'), wire('b', 'cam', '0')];
    const r = migrateBoardPadWires([{ id: 'uno', boardKind: 'arduino-uno' }, ...boards], ws);
    expect(r.wires).toBe(ws);
    expect(r.dropped).toHaveLength(0);
  });

  it('never throws on malformed input', () => {
    expect(() => migrateBoardPadWires(boards, [{ id: 'z' } as unknown as Wire])).not.toThrow();
    expect(() => migrateBoardPadWires(undefined as never, undefined as never)).not.toThrow();
  });

  it('loadProjectState drops the dangling wires and shows a notice', () => {
    useMessageDialogStore.getState().close();
    useSimulatorStore.getState().loadProjectState({
      boards: [
        { id: 'cam', boardKind: 'esp32-s3-cam', x: 0, y: 0, activeFileGroupId: 'g' } as never,
      ],
      fileGroups: { g: [{ name: 'sketch.ino', content: '' }] },
      components: [{ id: 'led0', metadataId: 'led', x: 300, y: 0, properties: {} } as never],
      wires: [wire('w48', 'cam', '48'), wire('w0', 'cam', '0')],
      activeBoardId: 'cam',
    });
    const ids = useSimulatorStore.getState().wires.map((w) => w.id);
    expect(ids).toEqual(['w0']);
    const d = useMessageDialogStore.getState();
    expect(d.open).toBe(true);
    expect(d.message).toContain('IO48');
  });
});
