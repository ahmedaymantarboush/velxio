// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { collectControls, installPartControlHitPad } from '../utils/partControlHitPad';

const rect = (el: Element, x: number, y: number, w: number, h: number, css = true) => {
  (el as HTMLElement).getBoundingClientRect = () =>
    ({ x, y, left: x, top: y, right: x + w, bottom: y + h, width: w, height: h }) as DOMRect;
  if (css) {
    Object.defineProperty(el, 'offsetWidth', { value: w * 3, configurable: true });
    Object.defineProperty(el, 'offsetHeight', { value: h * 3, configurable: true });
  }
};

function build() {
  const surface = document.createElement('div');
  const area = document.createElement('div');
  area.className = 'components-area';
  surface.appendChild(area);
  document.body.appendChild(surface);
  const host = document.createElement('velxio-fake');
  area.appendChild(host);
  const root = host.attachShadow({ mode: 'open' });
  const btn = document.createElement('button');
  const hidden = document.createElement('input');
  hidden.className = 'hide-input';
  hidden.style.cssText = 'position:absolute;clip:rect(0 0 0 0);width:1px;height:1px;margin:-1px';
  root.append(btn, hidden);
  rect(btn, 100, 100, 8, 4);
  rect(hidden, 20, 20, 1, 1, false);
  return { surface, area, host, btn, hidden };
}

afterEach(() => { document.body.innerHTML = ''; });

describe('hit pad on the DOM', () => {
  it('ignores a clipped 1x1 hide-input and keeps the real button', () => {
    const { area, btn } = build();
    expect(collectControls(area).map((c) => c.el)).toEqual([btn]);
  });

  it('a press near the control gives it exactly one click, with the native one swallowed', async () => {
    const { surface, area, host, btn } = build();
    let clicks = 0;
    btn.addEventListener('click', () => clicks++);
    const off = installPartControlHitPad(surface, () => area, () => true);
    const at = { clientX: 104 + 5, clientY: 102 + 5, button: 0, bubbles: true, cancelable: true };
    host.dispatchEvent(new MouseEvent('mousedown', at));
    host.dispatchEvent(new MouseEvent('mouseup', at));
    // what the browser does next on a real mouseup: its own click, at the host
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    host.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(clicks).toBe(1);
    await new Promise((r) => setTimeout(r, 100));
    btn.click(); // later, a genuine click works again
    expect(clicks).toBe(2);
    off();
  });

  it('a press near a hidden input does nothing', () => {
    const { surface, area, host } = build();
    let downs = 0;
    const off = installPartControlHitPad(surface, () => area, () => true);
    window.addEventListener('mousedown', () => downs++);
    const ev = new MouseEvent('mousedown', { clientX: 22, clientY: 22, button: 0, bubbles: true, cancelable: true });
    host.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(downs).toBe(1);
    off();
  });
});
