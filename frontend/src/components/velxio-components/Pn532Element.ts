/**
 * Pn532Element.ts — `<velxio-pn532>` PN532 NFC reader module (I2C).
 *
 * The visual follows the red Elechouse-style PN532 V3 board that every
 * tutorial uses: the antenna coil printed round the edge, the PN532 and its
 * 27.12 MHz crystal, the interface header down the left edge, and the field
 * lamp the board actually has. The header is the one the module's own manual
 * prints for I2C mode (PN532 NFC RFID Module User Guide v3, "Interface": the
 * I2C pins share the HSU pins, VCC, GND, SDA and SCL on the front, the
 * toggle switch choosing the interface). IRQ and RSTO are broken out too. IRQ
 * is driven: low while a frame is waiting for the host, high otherwise, and
 * back to high on the host's read of the frame. The QEMU worker drives it
 * (`irq_pin` in the part's record); on a board whose firmware runs in the
 * tab, the tab twin drives the same pad on the same pin (hostPn532Irq).
 * RSTO is not modelled.
 *
 * The I2C behaviour lives in `simulation/parts/Pn532Part.ts::VirtualPn532`
 * (address 0x24, the framed protocol of UM0701-02 §6.2) and is attached by
 * the `pn532` entry in that file. The tag it reads is on the air
 * (`simulation/nfc/nfcAir.ts`), not on a wire.
 *
 * Per CLAUDE.md §6a this MUST be a real Web Component — the wire system reads
 * `pinInfo` from the DOM node to place wire endpoints on pin tips.
 */

const BODY_W = 150;
const BODY_H = 96;

// Left-edge 0.1" header. `x`/`y` are the pin tips the wire system snaps to.
const PIN_X = 9;
const PIN_SPACING = 14;
const PIN_Y0 = 12;
const PIN_NAMES = ['VCC', 'GND', 'SDA', 'SCL', 'IRQ', 'RSTO'] as const;
// Ring colours follow the module: power red/brown, I2C blue/teal, the rest grey.
const PIN_RING = ['#C08540', '#B4AEAB', '#007ADB', '#009E9B', '#8E8E8E', '#8E8E8E'];

function signalsFor(name: string) {
  if (name === 'GND') return [{ type: 'power', signal: 'GND' }];
  if (name === 'VCC') return [{ type: 'power', signal: 'VCC' }];
  if (name === 'SDA') return [{ type: 'i2c', signal: 'SDA' }];
  if (name === 'SCL') return [{ type: 'i2c', signal: 'SCL' }];
  return [];
}

class Pn532Element extends HTMLElement {
  /** The antenna is on: the board's field lamp is lit. Mirrors the model. */
  fieldOn = false;

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
  }

  connectedCallback(): void {
    this.render();
  }

  /** Wire system reads this from the DOM — do NOT memoize. */
  get pinInfo() {
    return PIN_NAMES.map((name, i) => ({
      name,
      x: PIN_X,
      y: PIN_Y0 + i * PIN_SPACING,
      number: i + 1,
      signals: signalsFor(name),
    }));
  }

  /** Called by the part when the reader turns its antenna on or off. */
  setFieldOn(on: boolean): void {
    if (this.fieldOn === on) return;
    this.fieldOn = on;
    const lamp = this.shadowRoot?.querySelector('#field-lamp') as SVGCircleElement | null;
    if (lamp) {
      lamp.setAttribute('fill', on ? '#7CFF6B' : '#2C3A2C');
      lamp.setAttribute('stroke', on ? '#C8FFBC' : '#4A5A4A');
    }
    const coil = this.shadowRoot?.querySelector('#coil') as SVGPathElement | null;
    if (coil) coil.setAttribute('stroke', on ? '#FFD9A0' : '#D8D8D2');
  }

  private render(): void {
    if (!this.shadowRoot) return;
    const lamp = this.fieldOn ? '#7CFF6B' : '#2C3A2C';
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: inline-block; line-height: 0; }
        svg { display: block; user-select: none; -webkit-user-select: none; }
      </style>
      <svg width="${BODY_W}" height="${BODY_H}" xmlns="http://www.w3.org/2000/svg">
        <!-- Red PCB -->
        <rect stroke="#8E1F1F" fill="#B32222" x=".5" y=".5"
              width="${BODY_W - 1}" height="${BODY_H - 1}" rx="6" />

        <!-- Antenna coil round the edge: four turns, as the board prints them -->
        <g id="coil" fill="none" stroke="#D8D8D2" stroke-width="2" stroke-linecap="round">
          <path d="M 20 8 H ${BODY_W - 8} V ${BODY_H - 8} H 20 V 8 Z" />
          <path d="M 24 12 H ${BODY_W - 12} V ${BODY_H - 12} H 24 V 12 Z" stroke-width="1.6" />
          <path d="M 28 16 H ${BODY_W - 16} V ${BODY_H - 16} H 28 V 16 Z" stroke-width="1.2" />
        </g>

        <!-- Corner mounting holes -->
        <g fill="#5A0F0F" stroke="#8E1F1F" stroke-width="0.6">
          <circle cx="${BODY_W - 14}" cy="14" r="2.6" />
          <circle cx="${BODY_W - 14}" cy="${BODY_H - 14}" r="2.6" />
        </g>

        <!-- PN532 package -->
        <rect x="52" y="26" width="40" height="34" rx="2" fill="#15151A" stroke="#3A3A44" />
        <text x="72" y="42" text-anchor="middle" font-family="monospace" font-size="7" fill="#DDD">PN532</text>
        <text x="72" y="51" text-anchor="middle" font-family="monospace" font-size="4.6" fill="#9A9AA6">NFC 13.56MHz</text>

        <!-- Crystal and passives -->
        <rect x="100" y="30" width="14" height="9" rx="2" fill="#C9C9C4" stroke="#8F8F8A" />
        <g fill="#C8A165">
          <rect x="100" y="48" width="7" height="5" rx="1" />
          <rect x="112" y="48" width="7" height="5" rx="1" />
          <rect x="100" y="58" width="7" height="5" rx="1" />
        </g>

        <!-- The field lamp the board has beside the antenna -->
        <circle id="field-lamp" cx="${BODY_W - 34}" cy="70" r="3.6"
                fill="${lamp}" stroke="#4A5A4A" stroke-width="0.8" />
        <text x="${BODY_W - 34}" y="80" text-anchor="middle" font-family="monospace"
              font-size="4" fill="#F3D9D9">FIELD</text>

        <!-- 6-pin header + labels -->
        <g font-family="monospace" font-size="6" font-weight="300" fill="#FFF">
          ${PIN_NAMES.map(
            (name, i) =>
              `<text x="${PIN_X + 9}" y="${PIN_Y0 + i * PIN_SPACING + 2}">${name}</text>`,
          ).join('')}
        </g>
        <g fill="#9D9D9A" stroke-width="0.4">
          ${PIN_NAMES.map(
            (_, i) =>
              `<circle stroke="${PIN_RING[i]}" cx="${PIN_X}" cy="${PIN_Y0 + i * PIN_SPACING}" r="3.2" />`,
          ).join('')}
        </g>
      </svg>
    `;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('velxio-pn532')) {
  customElements.define('velxio-pn532', Pn532Element);
}

export type { Pn532Element };
