// @vitest-environment jsdom
/**
 * A button a part draws in its own shadow root works on the canvas.
 *
 * The wrapper in DynamicComponent stops mousedown in the CAPTURE phase for
 * every tag it does not recognise, so the press never reaches the element's
 * shadow DOM. A shadow event is retargeted to the host element, so the tag
 * whitelist in utils/partOwnsPointer.ts cannot name a button: the MAX98357A's
 * SPK button, the INMP441's MIC/TONE/FILE and the OV2640's CAM/FILE all looked
 * alive and ignored every press. The elements' own tests missed it because
 * they dispatch the click straight at the shadow button, which skips the
 * wrapper - the very layer that was broken.
 *
 * So this test drives the real canvas: the real SimulatorCanvas, the real
 * store, the real element, and a mousedown + click on the button inside the
 * shadow root.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
const META_TEXT = readFileSync(resolve(process.cwd(), 'public/components-metadata.json'), 'utf-8');
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
  String(input).endsWith('/components-metadata.json')
    ? new Response(META_TEXT, { status: 200, headers: { 'content-type': 'application/json' } })
    : realFetch(input, init)) as typeof fetch;

/** Enough of an AudioContext for HostSpeaker.enable() to reach state 'on'. */
class FakeAudioContext {
  state = 'running';
  currentTime = 0;
  sampleRate = 48000;
  destination = {};
  resume = async () => {};
  close = async () => {};
  createBuffer = (_ch: number, frames: number) => ({
    copyToChannel: () => {},
    length: frames,
  });
  createBufferSource = () => ({
    buffer: null as unknown,
    connect: () => {},
    start: () => {},
  });
}
(globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;

// main.tsx registers the element; the canvas only creates the tag.
await import('../components/velxio-components/Max98357aElement');
const { SimulatorCanvas } = await import('../components/simulator/SimulatorCanvas');
const { useSimulatorStore } = await import('../store/useSimulatorStore');
const registry = (await import('../services/ComponentRegistry')).default;
await registry.loadPromise;

let host: HTMLDivElement;
let root: Root;

function resetStore() {
  const s = useSimulatorStore.getState();
  for (const id of s.boards.map((b) => b.id)) s.removeBoard(id);
  useSimulatorStore.setState({ components: [], wires: [] });
  s.setRunning(false);
}

function mouse(type: string, target: EventTarget, init: MouseEventInit = {}) {
  target.dispatchEvent(
    new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, button: 0, clientX: 300, clientY: 300, ...init }),
  );
}

const worldTransform = () => (host.querySelector('.canvas-world') as HTMLElement | null)?.style.transform ?? '';

function amp(): { el: HTMLElement; button: HTMLElement } {
  const el = host.querySelector('velxio-max98357a') as HTMLElement | null;
  if (!el) throw new Error('the MAX98357A did not render');
  const button = el.shadowRoot?.querySelector('[data-host]') as HTMLElement | null;
  if (!button) throw new Error('the SPK button is not in the part shadow root');
  return { el, button };
}

beforeEach(async () => {
  resetStore();
  useSimulatorStore.getState().addComponent({
    id: 'amp1',
    metadataId: 'max98357a',
    x: 300,
    y: 300,
    properties: { vdd: 5, gain: 'float', sdMode: 'mix', loadOhms: 4 },
  } as never);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(SimulatorCanvas));
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetStore();
});

describe('a part control inside its shadow root, pressed on the canvas', () => {
  it('the SPK button receives the press and turns the host speaker on', async () => {
    await act(async () => useSimulatorStore.getState().setRunning(true));
    const { el, button } = amp();
    const before = worldTransform();
    let pressesOnElement = 0;
    let pressesOnButton = 0;
    el.addEventListener('mousedown', () => pressesOnElement++);
    button.addEventListener('mousedown', () => pressesOnButton++);

    await act(async () => {
      mouse('mousedown', button);
      mouse('mouseup', button);
      mouse('click', button);
    });

    expect(pressesOnButton, 'the press reached the button, not just the host').toBe(1);
    expect(pressesOnElement, 'and it bubbled out of the shadow root').toBe(1);
    expect(button.getAttribute('data-state'), 'the speaker is on').toBe('on');
    expect(worldTransform(), 'and the canvas did not pan').toBe(before);
  });

  it('a press on the part body is still the canvas press, not the element press', async () => {
    await act(async () => useSimulatorStore.getState().setRunning(true));
    const { el } = amp();
    const svg = el.shadowRoot!.querySelector('svg')!;
    let pressesOnElement = 0;
    el.addEventListener('mousedown', () => pressesOnElement++);

    await act(async () => {
      mouse('mousedown', svg);
      mouse('mouseup', svg);
    });

    expect(pressesOnElement, 'the wrapper still swallows a press on the artwork').toBe(0);
  });

  it('while the simulation is stopped the press belongs to the canvas, as before', async () => {
    await act(async () => {
      useSimulatorStore.getState().addBoard('arduino-uno' as never, 700, 500);
    });
    const { button } = amp();
    let pressesOnButton = 0;
    button.addEventListener('mousedown', () => pressesOnButton++);

    await act(async () => {
      mouse('mousedown', button);
      mouse('mouseup', button);
    });

    // Stopped, the wrapper keeps the press so the part can be picked up and
    // moved: the exemption is only for a running simulation, like the tag
    // whitelist it sits next to.
    expect(pressesOnButton, 'stopped: the wrapper keeps the press').toBe(0);
    expect(button.getAttribute('data-state')).toBe('off');
  });
});
