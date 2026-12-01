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
 *
 * The CAM / FILE buttons under the body are the host camera's switch (the same
 * idea as the MIC / TONE / FILE buttons on the INMP441): CAM opens this
 * machine's webcam, FILE feeds a still image in as the sensor's signal. The
 * row stays hidden until the part attaches a host camera, so a board whose
 * frames have nowhere to go does not offer a button that does nothing.
 *
 * A real Web Component: the wire system reads `pinInfo` from the DOM node.
 */
const W = 150;
const H = 160;
const PIN_X = 9;
const PIN_Y0 = 16;
const SP = 15;

const LEFT = ['3V3', 'GND', 'SIOC', 'SIOD', 'VSYNC', 'HREF', 'PCLK', 'XCLK', 'RESET'] as const;
const RIGHT = ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'PWDN'] as const;

/** Tooltip for the host-camera button: what a click will do. */
function CAM_TITLE(state: string): string {
  if (state === 'on') return 'This machine is the sensor. Click to stop.';
  if (state === 'starting') return 'Waiting for the browser…';
  if (state === 'error') return 'The browser blocked the camera. Click to try again.';
  return "Feed this sensor from this machine's camera";
}

function signalsFor(name: string): Array<unknown> {
  if (name === '3V3') return [{ type: 'power', signal: 'VCC', voltage: 3.3 }];
  if (name === 'GND') return [{ type: 'power', signal: 'GND' }];
  if (name === 'SIOD') return [{ type: 'i2c', signal: 'SDA' }];
  if (name === 'SIOC') return [{ type: 'i2c', signal: 'SCL' }];
  return [];
}

class Ov2640Element extends HTMLElement {
  /** Host camera state ('off' | 'starting' | 'on' | 'error'), set by the part. */
  hostCamera = 'off';
  /** Which source is live: 'webcam' or 'file'. */
  hostCameraMode = 'webcam';
  /** True once the part has attached a host camera: only then is the row shown. */
  private hostAttached = false;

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

  /** Show the host camera switch: CAM / FILE, with what the adapter reports. */
  setHostCamera(state: string, _label: string, mode: string = 'webcam'): void {
    this.hostCamera = state;
    this.hostCameraMode = mode;
    this.hostAttached = true;
    const root = this.shadowRoot;
    const row = root?.querySelector('[data-cam-row]') as HTMLElement | null;
    if (row) row.hidden = false;
    const cam = root?.querySelector('[data-cam]');
    if (cam) {
      cam.textContent = state === 'error' ? 'ERR' : state === 'starting' ? '...' : 'CAM';
      cam.setAttribute('title', CAM_TITLE(state));
    }
    // Only the live source is lit; the other stays available to switch to.
    cam?.setAttribute('data-state', mode === 'webcam' ? state : 'off');
    const file = root?.querySelector('[data-mode=file]');
    file?.setAttribute('data-state', mode === 'file' ? state : 'off');
  }

  private render(): void {
    if (!this.shadowRoot) return;
    const rings = this.pinInfo
      .map(
        (p) =>
          `<circle cx="${p.x}" cy="${p.y}" r="3.5" fill="#c9a24b" stroke="#8a6d22" stroke-width=".4"/>`,
      )
      .join('');
    const labels = this.pinInfo
      .map((p) => {
        const left = p.x < W / 2;
        return `<text x="${left ? p.x + 8 : p.x - 8}" y="${p.y + 2.3}" text-anchor="${left ? 'start' : 'end'}">${p.name}</text>`;
      })
      .join('');
    this.shadowRoot.innerHTML = `
      <style>:host{display:inline-block;line-height:0} svg{display:block;user-select:none}
        .row{display:flex;gap:2px;justify-content:center;margin:2px auto 0;width:${W}px}
        .row[hidden]{display:none}
        button,label{display:block;padding:0 3px;font:6px/1.6 monospace;letter-spacing:.4px;
          color:#CFE8FF;background:#12324F;border:1px solid #2E7FD0;border-radius:3px;cursor:pointer}
        button:hover,label:hover{color:#FFF;border-color:#7AB6F0}
        [data-state=on]{color:#0F1A12;background:#3BD16F;border-color:#3BD16F}
        [data-state=starting]{color:#1A1A0F;background:#D0A02E;border-color:#D0A02E}
        [data-state=error]{color:#FFF;background:#B3352C;border-color:#B3352C}</style>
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
      </svg>
      <div class="row" data-cam-row hidden>
        <button data-cam data-mode="webcam" data-state="off" type="button" title="${CAM_TITLE('off')}">CAM</button>
        <label data-mode="file" data-state="off" title="Feed a still image in as the sensor's frame">FILE
          <input data-file type="file" accept="image/*" hidden>
        </label>
      </div>`;
    const root = this.shadowRoot;
    root.querySelector('[data-cam]')?.addEventListener('click', () => {
      this.dispatchEvent(new CustomEvent('host-camera-toggle'));
    });
    root.querySelector('[data-file]')?.addEventListener('change', (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (f) this.dispatchEvent(new CustomEvent('host-camera-file', { detail: { file: f } }));
    });
    // A re-render (a second connectedCallback, a re-mount) starts from the
    // markup, so the buttons go back to what the part last reported.
    if (this.hostAttached) this.setHostCamera(this.hostCamera, 'CAM', this.hostCameraMode);
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('velxio-ov2640')) {
  customElements.define('velxio-ov2640', Ov2640Element);
}
export type { Ov2640Element };
