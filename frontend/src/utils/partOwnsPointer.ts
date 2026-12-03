/**
 * Which canvas parts handle their own mouse presses while the simulation runs.
 *
 * Every part on the canvas sits in a DynamicComponent wrapper that catches
 * mousedown in the CAPTURE phase, so it can start a drag or open the property
 * dialog. Catching it there and stopping it means the event never reaches the
 * element's shadow DOM. For a part whose own SVG handlers ARE the interaction
 * (a knob, a pushbutton, a keypad, a remote's keys) that silently kills it: the
 * part looks alive, the press does nothing, and nothing is logged anywhere.
 *
 * The tags listed here are let through while the simulation runs. The list is
 * tight on purpose: a part that has `attachEvents` but no pointer handler of
 * its own (a DHT22, an LED, a display) must keep the wrapper's behaviour, or
 * its sensor panel and property dialog stop opening.
 *
 * `__tests__/part-owns-pointer.test.ts` scans @wokwi/elements for every
 * element that binds its own mouse, pointer or touch handler and fails when
 * one is missing here. That is how `wokwi-ir-remote` was found: its keys
 * never fired `button-press`, so a gallery example whose whole point is
 * pressing them did nothing.
 */
export const OWN_POINTER_TAGS: ReadonlySet<string> = new Set([
  'wokwi-pushbutton',
  'wokwi-pushbutton-6mm',
  'wokwi-potentiometer',
  'wokwi-slide-potentiometer',
  'wokwi-slide-switch',
  'wokwi-dip-switch-8',
  'wokwi-analog-joystick',
  'wokwi-ky-040',
  'wokwi-membrane-keypad',
  'wokwi-rotary-dialer',
  'wokwi-ir-remote',
]);

/** True when a mousedown on this tag belongs to the element, not the canvas. */
export function tagOwnsPointer(tag: string): boolean {
  return OWN_POINTER_TAGS.has(tag.toLowerCase());
}

/** What counts as the part's own control inside its shadow root. */
const CONTROL_SELECTOR = 'button, input, select, textarea, [role="button"]';

/**
 * True when a press landed on a control the part renders inside its own shadow
 * root: the SPK button on the MAX98357A, MIC/TONE/FILE on the INMP441, CAM and
 * FILE on the OV2640.
 *
 * Those controls are invisible to the wrapper. A shadow event is retargeted to
 * the host element, so `target` at the wrapper is `velxio-max98357a` itself and
 * a tag whitelist cannot name the button; stopping the press in the capture
 * phase (which the wrapper does for every tag it does not recognise) made the
 * buttons dead while the part looked alive. Read the real innermost node from
 * composedPath() instead. `closest` stops at a shadow boundary, so this only
 * matches a control the part itself renders, never one above it.
 *
 * This only works while the part's shadow root is OPEN, which every velxio
 * element uses (attachShadow({ mode: 'open' })). A closed root hides its inner
 * nodes from composedPath(), so the wrapper would see nothing but the host
 * element and the part's controls would go dead exactly as these did - the
 * reason the rule reads the composed path rather than a list is that a list
 * can never name a node it is not allowed to see.
 */
export function pressIsOnPartControl(e: Event): boolean {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  const inner = path[0];
  if (!(inner instanceof Element)) return false;
  return inner.closest(CONTROL_SELECTOR) !== null;
}
