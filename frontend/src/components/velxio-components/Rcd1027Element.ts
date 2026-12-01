/**
 * Rcd1027Element.ts — RCD1027 coin vibration motor (10 mm x 2.7 mm ERM).
 *
 * wokwi-elements has no vibration motor, and the catalog's only motor art is
 * a bare DC motor in the online-only list, so the part ships its own drawing:
 * the flat metal can with the eccentric weight visible through the top face,
 * the two flying leads (red positive, blue negative) and a small readout of
 * what the shaft is doing.
 *
 * Geometry in drawing units (a 72 x 58 viewBox, shown at SCALE = 2 so the part
 * is 144 x 116 px on the canvas; pinInfo is in canvas px, i.e. times SCALE):
 *   body    centre (36, 20), radius 14 px (10 mm across)
 *   leads   leave the can at its bottom edge, tip at y = 46
 *   pins    '+' at (18, 46)   '-' at (54, 46), labels at y = 51,
 *   readout on its own line at y = 57
 *
 * The part's behaviour (simulation/parts/Rcd1027MotorPart.ts) sets the
 * attributes this element draws from (the readout and labels show even when
 * the part is not attached to a simulation, as 0 rpm / 0.0 G):
 *   running    present while the shaft turns
 *   rpm        shaft speed, revolutions per minute, as a number
 *   vibration  vibration force in G on a 100 g jig, as a number
 * A stopped motor has no `running` attribute and reads 0 rpm / 0.0 G.
 */

/** Drawing units (the 72 x 58 viewBox) and the factor that sizes it on the canvas. */
const VB_W = 72;
const VB_H = 58;
const SCALE = 2;
const W = VB_W * SCALE;
const H = VB_H * SCALE;
const CX = 36;
const CY = 20;
const R = 14;
const PIN_Y = 46;

const PIN_INFO = [
  { name: '+', x: 18 * SCALE, y: PIN_Y * SCALE, number: 1, signals: [] as Array<unknown> },
  { name: '-', x: 54 * SCALE, y: PIN_Y * SCALE, number: 2, signals: [] as Array<unknown> },
];

class Rcd1027Element extends HTMLElement {
  readonly pinInfo = PIN_INFO;

  static get observedAttributes(): string[] {
    return ['running', 'rpm', 'vibration'];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).innerHTML = `
      <style>
        :host { display: inline-block; line-height: 0; }
        svg   { display: block; overflow: visible; }
        .lead { stroke-width: 1.6; stroke-linecap: round; fill: none; }
        .pin-label {
          font: 700 8px monospace;
          text-anchor: middle;
          pointer-events: none;
        }
        .readout {
          font: 600 6px monospace;
          fill: #9be1ff;
          text-anchor: middle;
        }
        .weight { transform-origin: ${CX}px ${CY}px; }
        :host([running]) .weight {
          animation-name: rcd1027-spin;
          animation-timing-function: linear;
          animation-iteration-count: infinite;
          animation-duration: var(--spin, 1s);
        }
        .halo { opacity: 0; }
        :host([running]) .halo { animation: rcd1027-buzz .18s linear infinite; }
        @keyframes rcd1027-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        @keyframes rcd1027-buzz {
          0%   { opacity: .55; transform: translate(0, 0); }
          25%  { opacity: .25; transform: translate(0.8px, -0.8px); }
          50%  { opacity: .45; transform: translate(-0.8px, 0.6px); }
          75%  { opacity: .2;  transform: translate(0.5px, 0.8px); }
          100% { opacity: .55; transform: translate(0, 0); }
        }
      </style>
      <svg width="${W}" height="${H}" viewBox="0 0 ${VB_W} ${VB_H}">
        <!-- vibration halo, drawn behind the can -->
        <circle class="halo" cx="${CX}" cy="${CY}" r="${R + 6}" fill="none"
                stroke="#7fd0ff" stroke-width="2" stroke-dasharray="3 4" />

        <!-- flying leads: red +, blue - -->
        <path class="lead" d="M ${CX - 6} ${CY + R - 2} L 22 ${PIN_Y - 4} L 18 ${PIN_Y}" stroke="#c0392b" />
        <path class="lead" d="M ${CX + 6} ${CY + R - 2} L 50 ${PIN_Y - 4} L 54 ${PIN_Y}" stroke="#2b6fc0" />

        <!-- the can: a flat coreless coin motor -->
        <circle cx="${CX}" cy="${CY}" r="${R}" fill="#c9ccd2" stroke="#8d9299" stroke-width="1.2" />
        <circle cx="${CX}" cy="${CY}" r="${R - 2.4}" fill="#e4e7ec" stroke="#b4b9c0" stroke-width="0.8" />
        <!-- the eccentric weight, half a disc: what makes it buzz -->
        <g class="weight">
          <path d="M ${CX} ${CY} A ${R - 5} ${R - 5} 0 0 1 ${CX} ${CY - (R - 5)} Z" fill="#5b6470" opacity="0.85" />
          <circle cx="${CX}" cy="${CY}" r="2.2" fill="#8d9299" />
        </g>

        <text class="pin-label" x="18" y="51" fill="#e88">+</text>
        <text class="pin-label" x="54" y="51" fill="#8bf">-</text>
        <text class="readout" x="${CX}" y="${VB_H - 1}">0 rpm · 0.0 G</text>
      </svg>`;
  }

  connectedCallback(): void {
    this.render();
  }

  attributeChangedCallback(): void {
    this.render();
  }

  /** Draw what the part's attributes say: spin rate and the readout line. */
  private render(): void {
    const rpm = Number(this.getAttribute('rpm') ?? 0);
    const g = Number(this.getAttribute('vibration') ?? 0);
    const running = this.hasAttribute('running');
    const readout = this.shadowRoot?.querySelector('.readout');
    if (readout) {
      readout.textContent = running
        ? `${Math.round(Number.isFinite(rpm) ? rpm : 0).toLocaleString('en-US')} rpm · ${(
            Number.isFinite(g) ? g : 0
          ).toFixed(1)} G`
        : '0 rpm · 0.0 G';
    }
    // A 11,000 rpm shaft turns once every 5.5 ms; drawing it any slower than
    // that only has to read as "spinning", so the animation is capped.
    const spin = rpm > 0 ? Math.max(0.12, Math.min(1.2, 60 / rpm)) : 1.2;
    this.style.setProperty('--spin', `${spin.toFixed(3)}s`);
  }
}

if (!customElements.get('velxio-rcd1027')) {
  customElements.define('velxio-rcd1027', Rcd1027Element);
}
