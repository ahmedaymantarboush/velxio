/**
 * OV2640 camera module as a standalone part (SCCB on the I2C bus fabric).
 *
 * Layers: velxio-ov2640 element (components/velxio-components/Ov2640Element),
 * the catalog object `ov2640` in scripts/component-overrides.json, this
 * behaviour, the register model (simulation/ov2640/Ov2640Model) and, for
 * QEMU ESP32 boards, the worker twin (backend/app/services/esp32_ov2640.py).
 *
 * The SCCB control port answers on every board that has I2C. The DVP pixel
 * port (D0-D7, PCLK, VSYNC, HREF, XCLK) is a different story: Velxio's QEMU
 * builds a camera sink only on the plain ESP32 machine (I2S0 camera mode, the
 * ESP32-CAM path) and on the ESP32-S3 with the LCD_CAM patch. Where a sink
 * exists the part offers its own CAM / FILE buttons (the machine's webcam, or a
 * still image), and the frames go out through the same host-frame path a
 * sketch's own camera would: see simulation/camera/hostCamera.ts.
 */
import { PartSimulationRegistry } from './PartSimulationRegistry';
import { attachI2cPart, parseI2cAddress } from './i2cPart';
import { Ov2640, OV2640_ADDRESS } from '../ov2640/Ov2640Model';
import { attachOv2640Camera, hasCameraSink } from '../ov2640/Ov2640Camera';

PartSimulationRegistry.register('ov2640', {
  attachEvents: (element, simulator, _getPin, componentId, getPinResolver) => {
    const el = element as unknown as Record<string, unknown>;
    // The chip has one SCCB ID (0x60/0x61); the property exists so a test
    // can move it, the catalog offers only 0x30.
    const addr = parseI2cAddress(el.i2cAddress, OV2640_ADDRESS);
    const pidLow = el.revision !== undefined ? parseInt(String(el.revision), 16) : 0x42;
    const dev = new Ov2640({ address: addr, pidLow: Number.isFinite(pidLow) ? pidLow : 0x42 });

    const part = attachI2cPart({
      simulator,
      componentId,
      device: dev,
      pins: { sda: 'SIOD', scl: 'SIOC' },
      worker: { type: 'ov2640', props: { pidLow } },
    });

    // RESET is active low (datasheet: RESETB, internal pull-up).
    let unResetWatch: (() => void) | null = null;
    const resetPin = getPinResolver?.('RESET') ?? null;
    if (resetPin) {
      let last = resetPin.getCurrentState();
      unResetWatch = resetPin.onChange((state) => {
        if (last !== 'LOW' && state === 'LOW') {
          dev.hardwareReset();
          part.updateWorker({ hardwareReset: true });
        }
        last = state;
      });
    }

    // The CAM / FILE buttons and the header toggle exist only where a frame has
    // somewhere to go: a board whose bridge carries the host-frame path (the
    // ESP32 family).
    const cam =
      componentId && hasCameraSink(simulator)
        ? attachOv2640Camera(componentId, dev, simulator, { element })
        : null;

    return () => {
      unResetWatch?.();
      cam?.dispose();
      part.dispose();
    };
  },
});
