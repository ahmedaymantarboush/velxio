/**
 * Max98357aElement.ts: `<velxio-max98357a>` Maxim MAX98357A I2S class-D amp on
 * the common 7-pin breakout (VIN, GND, SD, GAIN, DIN, BCLK, LRC) with the
 * speaker terminals on the right. Behaviour in simulation/parts/AudioParts.ts.
 * A real Web Component: the wire system reads `pinInfo` from the DOM node.
 */
const W = 120;
const H = 130;
const PIN_X = 9;
const PIN_Y0 = 12;
const SP = 16;
const PINS = ['VIN', 'GND', 'SD', 'GAIN', 'DIN', 'BCLK', 'LRC'] as const;
const RING = ['#C08540', '#B4AEAB', '#D0A02E', '#9B59B6', '#2E9E5B', '#2E7FD0', '#8F5DBF'];
const SPK_X = W - 9;

/** Tooltip for the host-audio button: what a click will do. */
function HOST_TITLE(state: string, kind: 'speaker' | 'mic'): string {
  if (state === 'on') return kind === 'speaker' ? 'Playing on this machine. Click to mute.' : 'Machine microphone is the capsule. Click to stop.';
  if (state === 'starting') return 'Waiting for the browser…';
  if (state === 'error') return 'The browser blocked it. Click to try again.';
  return kind === 'speaker' ? 'Play this amplifier on this machine' : 'Feed this microphone from this machine';
}

function signalsFor(n: string) {
  if (n === 'VIN') return [{ type: 'power', signal: 'VCC' }];
  if (n === 'GND') return [{ type: 'power', signal: 'GND' }];
  if (n === 'DIN') return [{ type: 'i2s', signal: 'SD' }];
  if (n === 'BCLK') return [{ type: 'i2s', signal: 'SCK' }];
  if (n === 'LRC') return [{ type: 'i2s', signal: 'WS' }];
  return [];
}

class Max98357aElement extends HTMLElement {
  /** Supply volts (2.5..5.5). */
  vdd = 5;
  /** GAIN pin strapping: gnd-100k 15 dB, gnd 12, float 9, vdd 6, vdd-100k 3. */
  gain = 'float';
  /** SD_MODE: shutdown | right | mix | left. */
  sdMode = 'mix';
  /** Speaker impedance, ohms. */
  loadOhms = 4;
  /** Last decoded block (AmpOutput), set by the part. */
  lastOutput: unknown = null;
  /**
   * Highest peak (volts) of any decoded block since the last resetMaxOutput(),
   * set by the part. Only rises; a silent block never raises it. Unlike
   * lastOutput (one ~5 ms block) it answers "did this part produce output".
   */
  maxPeakV = 0;
  /** Highest block RMS (volts) since the last resetMaxOutput(), same rules as maxPeakV. */
  maxRmsV = 0;
  /** Zero maxPeakV and maxRmsV before a window you want to measure. lastOutput is untouched. */
  resetMaxOutput(): void {
    this.maxPeakV = 0;
    this.maxRmsV = 0;
  }
  /** Host speaker state ('off' | 'starting' | 'on' | 'error'), set by the part. */
  hostAudio = 'off';

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
  }
  connectedCallback(): void {
    this.render();
  }
  get pinInfo() {
    const left = PINS.map((name, i) => ({
      name,
      x: PIN_X,
      y: PIN_Y0 + i * SP,
      number: i + 1,
      signals: signalsFor(name),
    }));
    const spk = (['+', '-'] as const).map((name, i) => ({
      name: `SPK${name}`,
      x: SPK_X,
      y: 40 + i * 20,
      number: 8 + i,
      signals: [],
    }));
    return [...left, ...spk];
  }
  /**
   * Show the host speaker switch. `label` is what the part's adapter reports
   * (SPK when playing, ERR when the browser refused), so the button says what
   * the machine is actually doing rather than what was clicked.
   */
  setHostAudio(state: string, label: string): void {
    this.hostAudio = state;
    const b = this.shadowRoot?.querySelector('[data-host]');
    if (!b) return;
    b.textContent = label;
    b.setAttribute('data-state', state);
    b.setAttribute('title', HOST_TITLE(state, 'speaker'));
  }
  /** Output meter: peak volts and whether the output clips. */
  setLevel(peakV: number, clipped: boolean): void {
    const bar = this.shadowRoot?.querySelector('[data-meter]');
    if (bar) {
      bar.setAttribute('width', String(Math.min(40, peakV * 8)));
      bar.setAttribute('fill', clipped ? '#FF3B30' : '#3BD16F');
    }
  }
  private render(): void {
    if (!this.shadowRoot) return;
    this.shadowRoot.innerHTML = `
      <style>:host{display:inline-block;line-height:0} svg{display:block;user-select:none}
        button{display:block;margin:2px auto 0;padding:0 5px;font:6px/1.6 monospace;letter-spacing:.5px;
          color:#BBB;background:#1B1E23;border:1px solid #4A4F57;border-radius:3px;cursor:pointer}
        button:hover{color:#FFF;border-color:#7A8088}
        button[data-state=on]{color:#0F1A12;background:#3BD16F;border-color:#3BD16F}
        button[data-state=starting]{color:#1A1A0F;background:#D0A02E;border-color:#D0A02E}
        button[data-state=error]{color:#FFF;background:#B3352C;border-color:#B3352C}</style>
      <svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
        <rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="6" fill="#222" stroke="#BE9B72"/>
        <rect x="50" y="22" width="30" height="30" rx="2" fill="#20242B" stroke="#555"/>
        <text x="65" y="35" text-anchor="middle" font-family="monospace" font-size="5.5" fill="#DDD">MAX</text>
        <text x="65" y="43" text-anchor="middle" font-family="monospace" font-size="5.5" fill="#DDD">98357A</text>
        <text x="40" y="82" font-family="monospace" font-size="6" fill="#9BE1FF">I2S 3W CLASS-D</text>
        <rect x="40" y="92" width="40" height="6" fill="#111" stroke="#444"/>
        <rect data-meter x="40" y="92" width="0" height="6" fill="#3BD16F"/>
        <g font-family="monospace" font-size="6.5" fill="#FFF">
          ${PINS.map((n, i) => `<text x="${PIN_X + 8}" y="${PIN_Y0 + i * SP + 2}">${n}</text>`).join('')}
          <text x="${SPK_X - 22}" y="42">SPK+</text><text x="${SPK_X - 22}" y="62">SPK-</text>
        </g>
        <g fill="#9D9D9A" stroke-width=".4">
          ${PINS.map((_, i) => `<circle stroke="${RING[i]}" cx="${PIN_X}" cy="${PIN_Y0 + i * SP}" r="3.5"/>`).join('')}
          <circle stroke="#C08540" cx="${SPK_X}" cy="40" r="3.5"/><circle stroke="#B4AEAB" cx="${SPK_X}" cy="60" r="3.5"/>
        </g>
      </svg>
      <button data-host data-state="off" type="button" title="${HOST_TITLE('off', 'speaker')}">SPK</button>`;
    this.shadowRoot.querySelector('[data-host]')?.addEventListener('click', () => {
      this.dispatchEvent(new CustomEvent('host-audio-toggle'));
    });
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('velxio-max98357a')) {
  customElements.define('velxio-max98357a', Max98357aElement);
}
export type { Max98357aElement };
