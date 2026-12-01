/**
 * Ntag215Element.ts — `<velxio-ntag215>` NTAG215 NFC sticker.
 *
 * A passive Type 2 tag: no pins, no wires. It sits on the canvas and answers a
 * PN532 (or any reader on the NFC air) that turns its field on. The behaviour
 * lives in `simulation/nfc/Ntag215.ts` and is attached by the `ntag215` entry
 * in `simulation/nfc/Ntag215Part.ts`.
 *
 * Per CLAUDE.md §6a this MUST be a real Web Component. It has no pins, so
 * `pinInfo` is an empty list and the wire system has nothing to snap to.
 */

const SIZE = 72;

class Ntag215Element extends HTMLElement {
  uid = '04A1B2C3D4E5F6';
  channel = '';
  ndefType = 'none';
  ndefText = '';
  password = '';
  pack = '0000';
  protect = 'write';
  locked = false;
  /** Text of the first NDEF record after a reader wrote to the tag. */
  ndefReadback = '';
  memoryHex = '';
  private powered = false;

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
  }

  connectedCallback(): void {
    this.render();
  }

  get pinInfo() {
    return [];
  }

  /** The part tells the sticker when a reader's field reaches it. */
  setFieldOn(on: boolean): void {
    this.powered = on;
    this.render();
  }

  refresh(): void {
    this.render();
  }

  private render(): void {
    if (!this.shadowRoot) return;
    const ring = this.powered ? '#2ECC71' : '#9AA3AD';
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: inline-block; line-height: 0; }
        svg { display: block; user-select: none; -webkit-user-select: none; }
      </style>
      <svg width="${SIZE}" height="${SIZE}" xmlns="http://www.w3.org/2000/svg">
        <circle cx="36" cy="36" r="34" fill="#F4F1EA" stroke="${ring}" stroke-width="${this.powered ? 3 : 1.5}" />
        <g fill="none" stroke="#B9B2A3" stroke-width="1.2" transform="translate(36 31) scale(0.82) translate(-36 -36)">
          <rect x="12" y="12" width="48" height="48" rx="6" />
          <rect x="17" y="17" width="38" height="38" rx="4" />
          <rect x="22" y="22" width="28" height="28" rx="3" />
        </g>
        <rect x="30" y="25" width="12" height="12" rx="1.5" fill="#1C1C1C" />
        <text x="36" y="65" text-anchor="middle" font-family="monospace" font-size="6" fill="#5B5547">NTAG215</text>
      </svg>
    `;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('velxio-ntag215')) {
  customElements.define('velxio-ntag215', Ntag215Element);
}

export type { Ntag215Element };
