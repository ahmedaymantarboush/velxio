/**
 * Ov2640Element.ts - OV2640 camera module (standalone DVP + SCCB breakout).
 *
 * The 18-pin breakout every ESP32 camera project uses: power, SCCB (SIOC,
 * SIOD), the DVP port (VSYNC, HREF, PCLK, XCLK, D0-D7) and the RESET / PWDN
 * control pins. D0..D7 are the sensor's Y2..Y9 output bits (datasheet
 * Table 4 names the video port Y0..Y9; the 8-bit DVP uses Y2..Y9).
 *
 * Geometry: 120 x 150 px board, 9 pins down each side, 12 px pitch, the pin
 * tips on the board edge. Left column top to bottom: 3V3, GND, SIOC, SIOD,
 * VSYNC, HREF, PCLK, XCLK, RESET. Right column: D0..D7, PWDN.
 */

const W = 120;
const H = 150;
const PITCH = 12;
const TOP = 14;

const LEFT = ['3V3', 'GND', 'SIOC', 'SIOD', 'VSYNC', 'HREF', 'PCLK', 'XCLK', 'RESET'];
const RIGHT = ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'PWDN'];

function signalsOf(name: string): Array<unknown> {
  if (name === '3V3') return [{ type: 'power', signal: 'VCC', voltage: 3.3 }];
  if (name === 'GND') return [{ type: 'power', signal: 'GND' }];
  if (name === 'SIOD') return [{ type: 'i2c', signal: 'SDA' }];
  if (name === 'SIOC') return [{ type: 'i2c', signal: 'SCL' }];
  return [];
}

const PIN_INFO = [
  ...LEFT.map((name, i) => ({ name, x: 0, y: TOP + i * PITCH, number: i + 1, signals: signalsOf(name) })),
  ...RIGHT.map((name, i) => ({ name, x: W, y: TOP + i * PITCH, number: i + 10, signals: signalsOf(name) })),
];

class Ov2640Element extends HTMLElement {
  readonly pinInfo = PIN_INFO;

  constructor() {
    super();
    const labels = PIN_INFO.map((p) => {
      const left = p.x === 0;
      return `<text class="pl" x="${left ? 4 : W - 4}" y="${p.y + 2.5}" text-anchor="${left ? 'start' : 'end'}">${p.name}</text>`;
    }).join('');
    const pads = PIN_INFO.map((p) => `<circle cx="${p.x === 0 ? 1.5 : W - 1.5}" cy="${p.y}" r="2" fill="#c9a24b"/>`).join('');
    this.attachShadow({ mode: 'open' }).innerHTML = `
      <style>
        :host { display: inline-block; line-height: 0; }
        svg { display: block; overflow: visible; }
        .pl { font: 600 5.5px monospace; fill: #e8eef8; pointer-events: none; }
      </style>
      <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
        <rect width="${W}" height="${H}" rx="4" fill="#16385e" stroke="#0b1f36"/>
        ${pads}
        <rect x="38" y="30" width="44" height="44" rx="3" fill="#2b2b2b" stroke="#111"/>
        <circle cx="60" cy="52" r="15" fill="#0a0a12" stroke="#555" stroke-width="2"/>
        <circle cx="60" cy="52" r="7" fill="#1d2a5a"/>
        <circle cx="56" cy="48" r="2.2" fill="#6f86d6" opacity="0.6"/>
        <rect x="42" y="88" width="36" height="14" rx="1.5" fill="#222"/>
        <text x="60" y="98" text-anchor="middle" font-size="7" font-family="monospace" fill="#ddd" font-weight="bold">OV2640</text>
        <text x="60" y="124" text-anchor="middle" font-size="5.5" font-family="monospace" fill="#9fb4d4">2MP DVP + SCCB</text>
        ${labels}
      </svg>`;
  }
}

if (!customElements.get('velxio-ov2640')) {
  customElements.define('velxio-ov2640', Ov2640Element);
}
