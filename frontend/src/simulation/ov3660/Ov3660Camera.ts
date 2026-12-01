/**
 * Host-side frame source for the OV3660 part and the ESP32-S3-CAM board.
 *
 * The same host-frame path the OV2640 uses (see Ov2640Camera.ts and
 * simulation/camera/moduleCamera.ts): JPEG frames from the user's webcam or a
 * picked still go to the board's sendCameraAttach / sendCameraFrame, and the
 * QEMU LCD_CAM device hands them to the guest's esp32-camera driver. The
 * sensor's own registers say how big a frame to capture: the OV3660 reports
 * its size in X_OUTPUT_SIZE (0x3808/0x3809, 0x380A/0x380B) rather than the
 * OV2640's ZMOW/ZMOH/ZMHH.
 *
 * The OV3660 has hardware JPEG, so a JPEG frame is what the driver asks for and
 * what this path delivers, exactly as on the OV2640. The capture ladder still
 * tops out at the shared 1600x1200 bound (hostCamera's FRAME_MAX_*), so a
 * guest that programs QXGA 2048x1536 gets a 1600x1200 frame: the driver reads
 * the size out of the JPEG header, so the frame is valid, just smaller than the
 * window. QVGA to SXGA come through at the size the guest asked for.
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
import type { Ov3660 } from './Ov3660Model';

export { hasCameraSink };
export type { CameraSink };

/** The frame path's byte budget, the same one the OV2640 path uses. */
export const OV3660_MAX_FRAME_BYTES = MAX_FRAME_BYTES;

/** What the sensor reports when the guest has not set a size yet. */
const DEFAULT_W = 320;
const DEFAULT_H = 240;

/** Deliver one JPEG to the part and, when the board has a sink, to the guest. */
export function injectFrame(
  device: Ov3660,
  sink: CameraSink | null,
  jpeg: Uint8Array,
  width = DEFAULT_W,
  height = DEFAULT_H,
): boolean {
  return injectModuleFrame(device, sink, jpeg, width, height, OV3660_MAX_FRAME_BYTES);
}

/** The frame size the guest programmed: X_OUTPUT_SIZE, clamped to the ladder. */
export function sensorFrameSize(device: Ov3660): CameraSize {
  return clampFrameSize({
    width: device.outputWidth || DEFAULT_W,
    height: device.outputHeight || DEFAULT_H,
  });
}

export type Ov3660CameraOptions = Omit<ModuleCameraOptions, 'size' | 'maxBytes'>;

export type Ov3660CameraHandle = ModuleCameraHandle;

/** Register the header toggle and the element's buttons, and run the loop. */
export function attachOv3660Camera(
  componentId: string,
  device: Ov3660,
  sink: CameraSink | null,
  opts: Ov3660CameraOptions = {},
): Ov3660CameraHandle {
  return attachModuleCamera(componentId, device, sink, {
    ...opts,
    label: opts.label ?? 'OV3660',
    size: () => sensorFrameSize(device),
    maxBytes: OV3660_MAX_FRAME_BYTES,
  });
}
