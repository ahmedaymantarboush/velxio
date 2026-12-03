/**
 * Minimum hit area for the small controls a part draws on the canvas.
 *
 * At fit-to-view the canvas is zoomed out (34% on the TOOTA project), and a
 * pushbutton is ~8x5 screen px, the MAX98357A's SPK button ~7x4. Aiming a
 * click at that is a coin flip. This gives every control an invisible target
 * of at least MIN_HIT_PX x MIN_HIT_PX SCREEN pixels, centred on the control,
 * without drawing anything bigger.
 *
 * It works in screen space on purpose: a pad in part units would shrink with
 * the zoom, which is exactly when it is needed.
 *
 * No two pads overlap: a point on a control's own box always belongs to that
 * control, and a point inside several pads belongs to the nearest control
 * centre. So a dense part gets the largest non-overlapping targets rather
 * than overlapping ones.
 */
export const MIN_HIT_PX = 16;

const CONTROL_SELECTOR = 'button, input, select, textarea, [role="button"]';

export interface PartControl {
  el: HTMLElement;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Smallest CSS size (px, before the canvas zoom) a control must have to count as drawn. */
const MIN_DRAWN_CSS_PX = 3;

/**
 * A control a person can actually see. @wokwi/elements renders a keyboard-focus
 * input (class hide-input: clip rect(0 0 0 0), 1x1, margin -1px) in slide
 * switches, potentiometers and the rotary dialer. clip leaves the bounding box
 * at 1 CSS px, so a rect test alone would give each of them a pad at the
 * part's corner and swallow the press meant for the knob.
 */
export function isReallyVisible(el: HTMLElement, r: { width: number; height: number }): boolean {
  const cs = getComputedStyle(el);
  if (cs.visibility === 'hidden' || cs.display === 'none') return false;
  if (parseFloat(cs.opacity || '1') === 0) return false;
  if (cs.clip && cs.clip !== 'auto') return false;
  if (cs.clipPath && cs.clipPath !== 'none') return false;
  const w = el.offsetWidth || r.width;
  const h = el.offsetHeight || r.height;
  return w >= MIN_DRAWN_CSS_PX && h >= MIN_DRAWN_CSS_PX;
}

/** Every visible control rendered in the shadow root of a part under `area`. */
export function collectControls(area: ParentNode): PartControl[] {
  const out: PartControl[] = [];
  for (const host of Array.from(area.querySelectorAll<HTMLElement>('*'))) {
    const root = host.shadowRoot;
    if (!root) continue;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(CONTROL_SELECTOR))) {
      if ((el as HTMLInputElement).disabled) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (!isReallyVisible(el, r)) continue;
      out.push({ el, left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    }
  }
  return out;
}

/**
 * The control a press at (x, y) belongs to, and whether the press missed its
 * real box and was caught by the pad. Null when no control claims the point.
 */
export function controlAt(
  controls: PartControl[],
  x: number,
  y: number,
  min = MIN_HIT_PX,
): { control: PartControl; padded: boolean } | null {
  // A point on a control's own box is that control's, whatever pads say.
  for (const c of controls) {
    if (x >= c.left && x <= c.right && y >= c.top && y <= c.bottom) {
      return { control: c, padded: false };
    }
  }
  let best: PartControl | null = null;
  let bestD = Infinity;
  for (const c of controls) {
    const w = c.right - c.left;
    const h = c.bottom - c.top;
    const cx = (c.left + c.right) / 2;
    const cy = (c.top + c.bottom) / 2;
    const hw = Math.max(w, min) / 2;
    const hh = Math.max(h, min) / 2;
    if (Math.abs(x - cx) > hw || Math.abs(y - cy) > hh) continue;
    const d = (x - cx) ** 2 + (y - cy) ** 2;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best ? { control: best, padded: true } : null;
}

const RING = 'rgba(90,170,255,.95)';

/**
 * Wires the pad to the canvas: a hover ring + pointer cursor on a small
 * control, and a press near it that acts as a press on it. Only for presses
 * that would otherwise miss; a press that lands on the control itself is left
 * to the browser. `isActive` gates it (the simulation must be running, as for
 * every other part control). Returns the cleanup.
 */
export function installPartControlHitPad(
  surface: HTMLElement,
  area: () => ParentNode | null,
  isActive: () => boolean,
): () => void {
  let ringed: { el: HTMLElement; outline: string; offset: string; radius: string } | null = null;
  let cursorSet = false;
  let held: HTMLElement | null = null;
  let raf = 0;
  let last: MouseEvent | null = null;

  const clearRing = () => {
    if (ringed) {
      ringed.el.style.outline = ringed.outline;
      ringed.el.style.outlineOffset = ringed.offset;
      ringed.el.style.borderRadius = ringed.radius;
      ringed = null;
    }
    if (cursorSet) {
      surface.style.cursor = '';
      cursorSet = false;
    }
  };

  const hit = (e: MouseEvent) => {
    const a = area();
    if (!a || !isActive()) return null;
    const t = e.target as Element | null;
    if (!t || !surface.contains(t)) return null;
    if (t.closest?.('[data-pin-overlay]')) return null;
    return controlAt(collectControls(a), e.clientX, e.clientY);
  };

  const onMove = (e: MouseEvent) => {
    last = e;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const ev = last;
      if (!ev) return;
      const h = hit(ev);
      const small =
        h && (h.control.right - h.control.left < MIN_HIT_PX || h.control.bottom - h.control.top < MIN_HIT_PX);
      if (!h || !small) {
        clearRing();
        return;
      }
      const el = h.control.el;
      if (!ringed || ringed.el !== el) {
        clearRing();
        ringed = { el, outline: el.style.outline, offset: el.style.outlineOffset, radius: el.style.borderRadius };
        const scale = el.offsetWidth ? (h.control.right - h.control.left) / el.offsetWidth : 1;
        const px = 2 / (scale || 1);
        el.style.outline = `${px}px solid ${RING}`;
        el.style.outlineOffset = `${px / 2}px`;
      }
      if (h.padded) {
        surface.style.cursor = 'pointer';
        cursorSet = true;
      }
    });
  };

  const fire = (el: HTMLElement, type: string) =>
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, button: 0 }));

  const onDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const h = hit(e);
    if (!h || !h.padded) return; // on the control itself: native path
    e.stopPropagation();
    e.preventDefault();
    held = h.control.el;
    fire(held, 'mousedown');
  };

  const onUp = (e: MouseEvent) => {
    if (!held) return;
    const el = held;
    held = null;
    e.stopPropagation();
    fire(el, 'mouseup');
    el.click();
    // The browser still sends its own click after the real mouseup. The control
    // has had its one click above; swallow the native one so a control that
    // listens for click (a switch) is not toggled twice.
    const swallow = (c: Event) => {
      c.stopImmediatePropagation();
      c.preventDefault();
    };
    window.addEventListener('click', swallow, true);
    setTimeout(() => window.removeEventListener('click', swallow, true), 60);
  };

  window.addEventListener('mousedown', onDown, true);
  window.addEventListener('mouseup', onUp, true);
  surface.addEventListener('mousemove', onMove);
  surface.addEventListener('mouseleave', clearRing);
  return () => {
    window.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('mouseup', onUp, true);
    surface.removeEventListener('mousemove', onMove);
    surface.removeEventListener('mouseleave', clearRing);
    if (raf) cancelAnimationFrame(raf);
    clearRing();
  };
}
