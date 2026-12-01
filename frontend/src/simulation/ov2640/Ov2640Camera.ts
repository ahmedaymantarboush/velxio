/**
 * Host-side frame source for the OV2640 part.
 *
 * Reuses the ESP32-CAM host-frame injection path: JPEG frames from the user's
 * webcam (or a test image the user picked) go to the board's `sendCameraAttach
 * / sendCameraFrame / sendCameraDetach` (Esp32Bridge -> esp32_camera_* WebSocket
 * messages -> velxio_push_camera_frame in the QEMU worker -> the LCD_CAM
 * device on the S3 machine), and the header toggle is a componentCameraRegistry
 * entry, so the user sees one "Camera" button like every other component
 * camera.
 *
 * The capture itself lives in simulation/camera/hostCamera.ts and the shared
 * mechanics in simulation/camera/moduleCamera.ts: this file is the OV2640
 * binding of them, and it keeps the part's own buttons (CAM / FILE on
 * <velxio-ov2640>) and the header entry in step with it.
 *
 * What the frame reaches depends on the board (see Ov2640Part.ts):
 *   - a board that has no camera sink (AVR, RP2040) still gets the frame into
 *     the part (`device.frame`), but nothing in the guest can read pixels from
 *     it, so the part does not offer the buttons there at all;
 *   - a plain ESP32 QEMU board has the I2S0 camera peripheral behind the
 *     frame-push symbol;
 *   - an ESP32-S3 board with the LCD_CAM patch has the camera half of LCD_CAM.
 */
import { clampFrameSize, OV2640_MAX_FRAME_BYTES as MAX_FRAME_BYTES, type CameraSize } from '../camera/hostCamera';
import {
  attachModuleCamera,
  hasCameraSink,
  injectFrame as injectModuleFrame,
  type CameraSink,
  type ModuleCameraHandle,
  type ModuleCameraOptions,
} from '../camera/moduleCamera';
import type { Ov2640 } from './Ov2640Model';

export { hasCameraSink };
export type { CameraSink };

/** Same bound and ladder as the camera adapter (QEMU walker, 32 KiB cap). */
export const OV2640_MAX_FRAME_BYTES = MAX_FRAME_BYTES;

/** What the sensor's registers hold when the guest has not set a size yet. */
const DEFAULT_W = 320;
const DEFAULT_H = 240;

/** Deliver one JPEG to the part and, when the board has a sink, to the guest. */
export function injectFrame(
  device: Ov2640,
  sink: CameraSink | null,
  jpeg: Uint8Array,
  width = DEFAULT_W,
  height = DEFAULT_H,
): boolean {
  return injectModuleFrame(device, sink, jpeg, width, height, OV2640_MAX_FRAME_BYTES);
}

/**
 * The frame size the guest programmed into the sensor: ZMOW/ZMOH/ZMHH, the
 * same registers the SCCB model decodes (352x288 at power-on).
 */
export function sensorFrameSize(device: Ov2640): CameraSize {
  return clampFrameSize({
    width: device.outputWidth || DEFAULT_W,
    height: device.outputHeight || DEFAULT_H,
  });
}

export type Ov2640CameraOptions = Omit<ModuleCameraOptions, 'size' | 'maxBytes'>;

export type Ov2640CameraHandle = ModuleCameraHandle;

/** Register the header toggle and the element's buttons, and run the loop. */
export function attachOv2640Camera(
  componentId: string,
  device: Ov2640,
  sink: CameraSink | null,
  opts: Ov2640CameraOptions = {},
): Ov2640CameraHandle {
  return attachModuleCamera(componentId, device, sink, {
    ...opts,
    label: opts.label ?? 'OV2640',
    size: () => sensorFrameSize(device),
    maxBytes: OV2640_MAX_FRAME_BYTES,
  });
}
