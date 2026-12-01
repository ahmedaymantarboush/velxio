/**
 * Inmp441Element.ts: `<velxio-inmp441>` InvenSense INMP441 I2S MEMS microphone
 * on the common 6-pin breakout (SCK, WS, SD, L/R, VDD, GND). The behaviour
 * lives in simulation/parts/AudioParts.ts. Per CLAUDE.md 6a this is a real
 * Web Component: the wire system reads `pinInfo` from the DOM node.
 */
const W = 90;
const H = 110;
const PIN_X = 9;
const PIN_Y0 = 12;
const SP = 16;
const PINS = ['VDD', 'GND', 'SD', 'WS', 'SCK', 'L/R'] as const;
const RING = ['#C08540', '#B4AEAB', '#2E9E5B', '#8F5DBF', '#2E7FD0', '#D0A02E'];

function signalsFor(n: string) {
  if (n === 'VDD') return [{ type: 'power', signal: 'VCC' }];
  if (n === 'GND') return [{ type: 'power', signal: 'GND' }];
  if (n === 'SD') return [{ type: 'i2s', signal: 'SD' }];
  if (n === 'WS') return [{ type: 'i2s', signal: 'WS' }];
  if (n === 'SCK') return [{ type: 'i2s', signal: 'SCK' }];
  return [];
}

class Inmp441Element extends HTMLElement {
  /** 'tone' | 'silence' | 'noise' */
  source = 'tone';
  /** Hz of the test tone at the capsule. */
  frequency = 1000;
  /** Sound pressure level at the capsule, dB SPL. */
  spl = 94;
  /** L/R pin strapping: 'left' (GND) or 'right' (VDD). */
  lr = 'left';
  powered = true;
  private _level = 0;

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
  }
  connectedCallback(): void {
    this.render();
  }
  get pinInfo() {
    return PINS.map((name, i) => ({
      name,
      x: PIN_X,
      y: PIN_Y0 + i * SP,
      number: i + 1,
      signals: signalsFor(name),
    }));
  }
  /** Output activity 0..1, drawn as the sound-port glow. */
  set level(v: number) {
    this._level = Math.max(0, Math.min(1, v));
    const g = this.shadowRoot?.querySelector('[data-port]');
    if (g) g.setAttribute('fill', `rgba(255,${Math.round(220 - 160 * this._level)},60,${0.25 + 0.75 * this._level})`);
  }
  get level(): number {
    return this._level;
  }
  private render(): void {
    if (!this.shadowRoot) return;
    this.shadowRoot.innerHTML = `
      <style>:host{display:inline-block;line-height:0} svg{display:block;user-select:none}</style>
      <svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
        <rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="6" fill="#1D6FB8" stroke="#BE9B72"/>
        <rect x="42" y="14" width="34" height="34" rx="2" fill="#C9CCD1" stroke="#8A8D92"/>
        <circle data-port cx="59" cy="31" r="6" fill="rgba(255,220,60,0.25)" stroke="#555"/>
        <circle cx="59" cy="31" r="2" fill="#222"/>
        <rect x="44" y="58" width="30" height="12" rx="1.5" fill="#20242B" stroke="#3A3F48"/>
        <text x="59" y="67" text-anchor="middle" font-family="monospace" font-size="6" fill="#DDD">INMP441</text>
        <text x="44" y="90" font-family="monospace" font-size="6" fill="#CFE8FF">I2S MEMS MIC</text>
        <text x="44" y="98" font-family="monospace" font-size="5" fill="#CFE8FF">24-bit 61 dB SNR</text>
        <g font-family="monospace" font-size="6.5" fill="#FFF">
          ${PINS.map((n, i) => `<text x="${PIN_X + 8}" y="${PIN_Y0 + i * SP + 2}">${n}</text>`).join('')}
        </g>
        <g fill="#9D9D9A" stroke-width=".4">
          ${PINS.map((_, i) => `<circle stroke="${RING[i]}" cx="${PIN_X}" cy="${PIN_Y0 + i * SP}" r="3.5"/>`).join('')}
        </g>
      </svg>`;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('velxio-inmp441')) {
  customElements.define('velxio-inmp441', Inmp441Element);
}
export type { Inmp441Element };
