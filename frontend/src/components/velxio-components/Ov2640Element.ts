/**
 * Ov2640Element.ts - `<velxio-ov2640>` OV2640 camera module (standalone DVP +
 * SCCB breakout). Behaviour in simulation/parts/Ov2640Part.ts.
 *
 * The 18-pin breakout every ESP32 camera project uses: power, SCCB (SIOC,
 * SIOD), the DVP port (VSYNC, HREF, PCLK, XCLK, D0-D7) and RESET / PWDN.
 * D0..D7 are the sensor's Y2..Y9 output bits (datasheet Table 4 names the
 * video port Y0..Y9; the 8-bit DVP uses Y2..Y9).
 *
 * Layout, like the other breakout elements: pad rings sit inside the body
 * (PIN_X from the edge) and the horizontal label follows the pad, so nothing
 * is drawn outside the box and a rotated part keeps its labels inside.
 * 150 x 160 px, 9 pads per side, 14 px pitch.
 * Left, top to bottom: 3V3 GND SIOC SIOD VSYNC HREF PCLK XCLK RESET.
 * Right: D0 D1 D2 D3 D4 D5 D6 D7 PWDN.
 * A real Web Component: the wire system reads `pinInfo` from the DOM node.
 */
const W = 150;
const H = 160;
const PIN_X = 9;
const PIN_Y0 = 16;
const SP = 15;

const LEFT = ['3V3', 'GND', 'SIOC', 'SIOD', 'VSYNC', 'HREF', 'PCLK', 'XCLK', 'RESET'] as const;
const RIGHT = ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'PWDN'] as const;

function signalsFor(name: string): Array<unknown> {
  if (name === '3V3') return [{ type: 'power', signal: 'VCC', voltage: 3.3 }];
  if (name === 'GND') return [{ type: 'power', signal: 'GND' }];
  if (name === 'SIOD') return [{ type: 'i2c', signal: 'SDA' }];
  if (name === 'SIOC') return [{ type: 'i2c', signal: 'SCL' }];
  return [];
}

class Ov2640Element extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
  }

  connectedCallback(): void {
    this.render();
  }

  get pinInfo() {
    return [
      ...LEFT.map((name, i) => ({
        name,
        x: PIN_X,
        y: PIN_Y0 + i * SP,
        number: i + 1,
        signals: signalsFor(name),
      })),
      ...RIGHT.map((name, i) => ({
        name,
        x: W - PIN_X,
        y: PIN_Y0 + i * SP,
        number: i + 10,
        signals: signalsFor(name),
      })),
    ];
  }

  private render(): void {
    if (!this.shadowRoot) return;
    const rings = this.pinInfo
      .map((p) => `<circle cx="${p.x}" cy="${p.y}" r="3.5" fill="#c9a24b" stroke="#8a6d22" stroke-width=".4"/>`)
      .join('');
    const labels = this.pinInfo
      .map((p) => {
        const left = p.x < W / 2;
        return `<text x="${left ? p.x + 8 : p.x - 8}" y="${p.y + 2.3}" text-anchor="${left ? 'start' : 'end'}">${p.name}</text>`;
      })
      .join('');
    this.shadowRoot.innerHTML = `
      <style>:host{display:inline-block;line-height:0} svg{display:block;user-select:none}</style>
      <svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
        <rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="6" fill="#16385e" stroke="#0b1f36"/>
        <rect x="52" y="30" width="46" height="46" rx="3" fill="#2b2b2b" stroke="#111"/>
        <circle cx="75" cy="53" r="16" fill="#0a0a12" stroke="#555" stroke-width="2"/>
        <circle cx="75" cy="53" r="7.5" fill="#1d2a5a"/>
        <circle cx="71" cy="49" r="2.2" fill="#6f86d6" opacity=".6"/>
        <rect x="57" y="92" width="36" height="14" rx="1.5" fill="#222" stroke="#444"/>
        <text x="75" y="102" text-anchor="middle" font-family="monospace" font-size="7" font-weight="bold" fill="#ddd">OV2640</text>
        <text x="75" y="124" text-anchor="middle" font-family="monospace" font-size="5.5" fill="#9fb4d4">2MP DVP + SCCB</text>
        ${rings}
        <g font-family="monospace" font-size="6.5" fill="#fff">${labels}</g>
      </svg>`;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('velxio-ov2640')) {
  customElements.define('velxio-ov2640', Ov2640Element);
}
export type { Ov2640Element };
