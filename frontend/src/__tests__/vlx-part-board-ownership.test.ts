// @vitest-environment jsdom
/**
 * A part's board is derived from its wires: the Component type has only id,
 * metadataId, x, y and properties, so nothing on the part says which board it
 * belongs to. The behaviour is real but nothing pinned it, and the .vlx round
 * trip (buildVlxPayload -> importVlxFile) is where a stored field would have
 * had to carry it. This pins it: a part wired to a board that is NOT the
 * active one still belongs to that board after export and after import, and
 * the .vlx carries nothing but the wires for it.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { useEditorStore } from '../store/useEditorStore';
import { useSimulatorStore } from '../store/useSimulatorStore';
import { buildVlxPayload, importVlxFile } from '../utils/vlxFile';
import { traceDetailed } from '../simulation/PinTrace';

const BOARD_A = 'arduino-uno'; // the active board
const BOARD_B = 'arduino-uno-2'; // the one the part is wired to

function board(id: string) {
  return {
    id,
    boardKind: 'arduino-uno',
    x: id === BOARD_A ? 0 : 600,
    y: 0,
    activeFileGroupId: `group-${id}`,
    languageMode: 'arduino',
  } as never;
}

function wire(id: string, from: [string, string], to: [string, string]) {
  return {
    id,
    start: { componentId: from[0], pinName: from[1] },
    end: { componentId: to[0], pinName: to[1] },
    waypoints: [],
    color: '#0f0',
  } as never;
}

/** The board a part's pin reaches through the current wires. */
function boardOfPart(componentId: string, pinName: string): string | undefined {
  return traceDetailed(useSimulatorStore.getState() as never, componentId, pinName, 0).boardId;
}

beforeEach(() => {
  for (const id of [BOARD_A, BOARD_B]) {
    useEditorStore.getState().createFileGroup(`group-${id}`, [
      { name: 'sketch.ino', content: 'void setup(){}\nvoid loop(){}\n' },
    ]);
  }
  useSimulatorStore.setState({
    boards: [board(BOARD_A), board(BOARD_B)],
    activeBoardId: BOARD_A,
    components: [
      { id: 'led-on-b', metadataId: 'led', x: 700, y: 100, properties: { color: 'red' } },
      { id: 'led-loose', metadataId: 'led', x: 100, y: 300, properties: { color: 'green' } },
    ] as never,
    wires: [wire('w1', ['led-on-b', 'A'], [BOARD_B, '7'])],
  } as never);
});

describe('a part belongs to the board its wires reach, through .vlx export and import', () => {
  it('starts on the second board although the first one is active', () => {
    expect(useSimulatorStore.getState().activeBoardId).toBe(BOARD_A);
    expect(boardOfPart('led-on-b', 'A')).toBe(BOARD_B);
  });

  it('the exported payload stores no board on the part, only the wires that decide it', () => {
    const payload = buildVlxPayload({ name: 'own' });
    const part = payload.components.find((c) => c.id === 'led-on-b')!;
    expect(Object.keys(part).sort()).toEqual(['id', 'metadataId', 'properties', 'x', 'y']);
    expect(payload.wires).toHaveLength(1);
    expect(payload.wires[0].start.componentId).toBe('led-on-b');
    expect(payload.wires[0].end.componentId).toBe(BOARD_B);
    expect(payload.activeBoardId).toBe(BOARD_A);
  });

  it('still belongs to the second board after the payload is imported', async () => {
    const payload = buildVlxPayload({ name: 'own' });
    useSimulatorStore.setState({ components: [], wires: [], boards: [] } as never);
    useEditorStore.getState().deleteFileGroup(`group-${BOARD_A}`);
    useEditorStore.getState().deleteFileGroup(`group-${BOARD_B}`);

    const file = new File([JSON.stringify(payload)], 'own.vlx', { type: 'application/json' });
    await importVlxFile(file);

    const sim = useSimulatorStore.getState();
    expect(sim.boards.map((b) => b.id).sort()).toEqual([BOARD_A, BOARD_B].sort());
    expect(sim.activeBoardId).toBe(BOARD_A);
    expect(boardOfPart('led-on-b', 'A')).toBe(BOARD_B);
  });

  it('a part with no wires reaches no board: it follows the active one', async () => {
    expect(boardOfPart('led-loose', 'A')).toBeUndefined();
    const payload = buildVlxPayload({ name: 'own' });
    expect(payload.wires.some((w) => w.start.componentId === 'led-loose' || w.end.componentId === 'led-loose')).toBe(false);
    const file = new File([JSON.stringify(payload)], 'own.vlx', { type: 'application/json' });
    await importVlxFile(file);
    expect(boardOfPart('led-loose', 'A')).toBeUndefined();
  });
});
