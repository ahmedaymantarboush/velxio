// @vitest-environment jsdom
/**
 * The canvas must let a press through to every part that handles its own.
 *
 * DynamicComponent stops mousedown in the capture phase unless the part's tag
 * is in OWN_POINTER_TAGS. A wokwi element that binds its own mouse, pointer or
 * touch handler and is missing from that list looks alive on the canvas and
 * ignores every press. The IR remote shipped that way: its keys never fired
 * `button-press`, so the IR gallery examples received nothing.
 *
 * This reads the element sources out of the installed @wokwi/elements, so a
 * library bump that adds an interactive part fails here instead of in a
 * user's hands.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { OWN_POINTER_TAGS, pressIsOnPartControl, tagOwnsPointer } from '../utils/partOwnsPointer';

/** Boards render through BoardOnCanvas, not the DynamicComponent wrapper, so
 *  their reset buttons are not this list's business. */
const BOARDS = new Set([
  'wokwi-arduino-uno',
  'wokwi-arduino-mega',
  'wokwi-arduino-nano',
  'wokwi-franzininho',
]);

const OWN_HANDLER =
  /@(mousedown|pointerdown|touchstart)=|addEventListener\(\s*['"](mousedown|pointerdown|touchstart)['"]/;

function elementsWithOwnHandlers(): string[] {
  const require = createRequire(import.meta.url);
  const esm = join(dirname(require.resolve('@wokwi/elements/package.json')), 'dist', 'esm');
  const tags: string[] = [];
  for (const f of readdirSync(esm)) {
    if (!f.endsWith('-element.js')) continue;
    const src = readFileSync(join(esm, f), 'utf8');
    const tag = src.match(/customElement\(\s*['"]([a-z0-9-]+)['"]\s*\)/)?.[1];
    if (tag && OWN_HANDLER.test(src)) tags.push(tag);
  }
  return tags.sort();
}

describe('parts that own their pointer while the simulation runs', () => {
  it('finds the interactive elements in the installed library', () => {
    // A guard on the scan itself: if the dist layout changes and nothing
    // matches, the next test would pass on an empty list.
    const found = elementsWithOwnHandlers();
    expect(found).toContain('wokwi-pushbutton');
    expect(found).toContain('wokwi-membrane-keypad');
    expect(found).toContain('wokwi-ir-remote');
  });

  it('lets every wokwi part with its own press handler receive the press', () => {
    const missing = elementsWithOwnHandlers().filter(
      (tag) => !BOARDS.has(tag) && !OWN_POINTER_TAGS.has(tag),
    );
    expect(missing).toEqual([]);
  });

  it('lets the IR remote keys through, so a press transmits', () => {
    expect(tagOwnsPointer('wokwi-ir-remote')).toBe(true);
    expect(tagOwnsPointer('WOKWI-IR-REMOTE')).toBe(true);
  });

  it('keeps parts without a press handler on the canvas path', () => {
    // These have attachEvents but no pointer handler: a click must still
    // open their sensor panel or property dialog.
    for (const tag of ['wokwi-dht22', 'wokwi-led', 'wokwi-ir-receiver', 'wokwi-hc-sr04']) {
      expect(tagOwnsPointer(tag)).toBe(false);
    }
  });
});


// ─── Our own parts: a control in the shadow root ─────────────────────────────
//
// The whitelist above is for wokwi elements, whose interactive surface is the
// whole part. A velxio part is different: it draws a button inside its shadow
// root and the rest of the part is still canvas surface. A shadow event is
// retargeted to the host element, so a tag list can never name that button -
// which is how the MAX98357A's SPK button, the INMP441's MIC/TONE/FILE and the
// OV2640's CAM/FILE shipped dead while the parts looked alive. The fix is the
// generic rule in pressIsOnPartControl(), and this scan makes sure a part added
// later cannot quietly rely on something that is not there.

const VELXIO_DIR = resolve(process.cwd(), 'src/components/velxio-components');
const SHADOW_CONTROL = /<(button|input|select|textarea)\b/;

/** Elements that render a control inside their own shadow root, from source. */
function velxioElementsWithControls(): string[] {
  const tags: string[] = [];
  for (const f of readdirSync(VELXIO_DIR)) {
    if (!f.endsWith('.ts')) continue;
    const src = readFileSync(join(VELXIO_DIR, f), 'utf8');
    if (!SHADOW_CONTROL.test(src)) continue;
    const tag = src.match(/customElements\.define\(\s*['"]([a-z0-9-]+)['"]/)?.[1];
    if (tag) tags.push(tag);
  }
  return tags.sort();
}

/** The module that registers each one, so the test can instantiate it. */
const CONTROL_PART_MODULES: Record<string, () => Promise<unknown>> = {
  'velxio-inmp441': () => import('../components/velxio-components/Inmp441Element'),
  'velxio-max98357a': () => import('../components/velxio-components/Max98357aElement'),
  'velxio-ov2640': () => import('../components/velxio-components/Ov2640Element'),
};

describe('a control in a velxio part shadow root', () => {
  it('finds every such part in the tree, and knows how to load it', () => {
    const found = velxioElementsWithControls();
    // A guard on the scan itself: an empty list would make the tests below
    // pass on nothing.
    expect(found.length).toBeGreaterThan(0);
    expect(found).toEqual(Object.keys(CONTROL_PART_MODULES).sort());
  });

  for (const [tag, load] of Object.entries(CONTROL_PART_MODULES)) {
    it(`a press on ${tag}'s own control belongs to the part`, async () => {
      await load();
      const el = document.createElement(tag);
      document.body.appendChild(el);
      const control = el.shadowRoot?.querySelector(
        'button, input, select, textarea, [role="button"]',
      ) as HTMLElement | null;
      expect(control, `${tag} renders a control in its shadow root`).not.toBeNull();

      let pressOnControl: boolean | null = null;
      let pressOnBody: boolean | null = null;
      control!.addEventListener('mousedown', (e) => {
        pressOnControl = pressIsOnPartControl(e);
      });
      el.addEventListener('mousedown', (e) => {
        pressOnBody = pressIsOnPartControl(e);
      });
      control!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true }));
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true }));

      expect(pressOnControl, 'the control press reaches the part').toBe(true);
      expect(pressOnBody, 'the part body is still canvas surface').toBe(false);
      el.remove();
    });
  }
});
