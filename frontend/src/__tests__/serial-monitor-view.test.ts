// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useSimulatorStore } from '../store/useSimulatorStore';
import { SerialMonitor } from '../components/simulator/SerialMonitor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setOut(s: string) {
  const id = useSimulatorStore.getState().boards[0]!.id;
  useSimulatorStore.setState((st) => ({
    activeBoardId: id,
    boards: st.boards.map((b) => (b.id === id ? { ...b, serialOutput: s } : b)),
  }));
}
function type(el: HTMLInputElement, v: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('serial monitor view controls', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    setOut('READ 1\nREAD 1\nI2S underrun\nREAD 2\n');
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(createElement(SerialMonitor)));
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); });
  const out = () => host.querySelector('pre')!.textContent;

  it('hides lines, folds repeats, and freezes', () => {
    expect(out()).toContain('READ 2');
    const hide = host.querySelector('input[placeholder="hide (a, b)"]') as HTMLInputElement;
    act(() => type(hide, 'read'));
    expect(out()).toBe('I2S underrun\n');
    act(() => type(hide, ''));
    const boxes = [...host.querySelectorAll('label')];
    const click = (txt: string) => act(() => (boxes.find((l) => l.textContent!.includes(txt))!.querySelector('input') as HTMLInputElement).click());
    click('fold repeats');
    expect(out()).toContain('READ 1  (x2)');
    click('freeze');
    act(() => setOut('READ 1\nREAD 1\nI2S underrun\nREAD 2\nNEW LINE\n'));
    expect(out()).not.toContain('NEW LINE');
    expect(host.textContent).toContain('frozen');
    click('frozen');
    expect(out()).toContain('NEW LINE');
  });
});
