/**
 * Host-side frame source for the OV2640 part.
 *
 * Reuses the ESP32-CAM host-frame injection path: JPEG frames from the user's
 * webcam go to the board's `sendCameraAttach / sendCameraFrame /
 * sendCameraDetach` (Esp32Bridge -> esp32_camera_* WebSocket messages ->
 * velxio_push_camera_frame in the QEMU worker), and the header toggle is a
 * componentCameraRegistry entry, so the user sees one "Camera" button like
 * every other component camera.
 *
 * What the frame reaches depends on the board (see Ov2640Part.ts):
 *   - a board that has no camera sink (AVR, RP2040, ESP32-S3 on the stock
 *     QEMU build) still gets the frame into the part (`device.frame`), but
 *     nothing in the guest can read pixels from it;
 *   - a plain ESP32 QEMU board has the I2S0 camera peripheral behind the
 *     frame-push symbol.
 */
import { setComponentCamera, removeComponentCamera } from '../../lib/componentCameraRegistry';
import type { Ov2640 } from './Ov2640Model';

/** Same bound and ladder as hooks/useWebcamFrames (QEMU walker, 32 KiB cap). */
export const OV2640_MAX_FRAME_BYTES = 23000;
const QUALITY_LADDER = [0.6, 0.5, 0.4, 0.3, 0.2, 0.1];
const FRAME_W = 320;
const FRAME_H = 240;
const FRAME_INTERVAL_MS = 100;

export interface CameraSink {
  sendCameraAttach?: () => void;
  sendCameraFrame?: (jpeg: ArrayBuffer | Uint8Array, width?: number, height?: number) => void;
  sendCameraDetach?: () => void;
}

/** True when the simulator exposes the host-frame path (an ESP32 bridge). */
export function hasCameraSink(sim: unknown): sim is Required<CameraSink> {
  const s = sim as CameraSink | null;
  return (
    !!s &&
    typeof s.sendCameraAttach === 'function' &&
    typeof s.sendCameraFrame === 'function' &&
    typeof s.sendCameraDetach === 'function'
  );
}

/** Deliver one JPEG to the part and, when the board has a sink, to the guest. */
export function injectFrame(
  device: Ov2640,
  sink: CameraSink | null,
  jpeg: Uint8Array,
  width = FRAME_W,
  height = FRAME_H,
): boolean {
  if (jpeg.byteLength === 0 || jpeg.byteLength > OV2640_MAX_FRAME_BYTES) return false;
  device.setFrame({ data: jpeg, width, height });
  if (hasCameraSink(sink)) sink.sendCameraFrame(jpeg, width, height);
  return true;
}

export interface Ov2640CameraHandle {
  dispose(): void;
}

/** Register the header toggle and run the webcam loop while it is on. */
export function attachOv2640Camera(
  componentId: string,
  device: Ov2640,
  sink: CameraSink | null,
  label = 'OV2640',
): Ov2640CameraHandle {
  let status: 'off' | 'live' | 'error' = 'off';
  let reason: string | undefined;
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let video: HTMLVideoElement | null = null;
  let canvas: HTMLCanvasElement | null = null;

  const publish = () =>
    setComponentCamera(componentId, { label, status, reason, toggle: () => (status === 'live' ? stop() : void start()) });

  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    if (hasCameraSink(sink)) sink.sendCameraDetach();
    device.setFrame(null);
    status = 'off';
    reason = undefined;
    publish();
  };

  const encode = (c: HTMLCanvasElement): Promise<Uint8Array | null> =>
    new Promise((resolve) => {
      let i = 0;
      const next = () => {
        if (i >= QUALITY_LADDER.length) return resolve(null);
        c.toBlob(async (b) => {
          if (!b) return resolve(null);
          if (b.size <= OV2640_MAX_FRAME_BYTES) return resolve(new Uint8Array(await b.arrayBuffer()));
          i++;
          next();
        }, 'image/jpeg', QUALITY_LADDER[i]);
      };
      next();
    });

  const start = async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: FRAME_W, height: FRAME_H, frameRate: { ideal: 10, max: 15 } },
        audio: false,
      });
    } catch (e) {
      status = 'error';
      reason = (e as { name?: string }).name === 'NotAllowedError' ? 'Camera permission denied' : 'No camera available';
      publish();
      return;
    }
    video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    try {
      await video.play();
    } catch {
      /* the next tick proceeds */
    }
    canvas = document.createElement('canvas');
    canvas.width = FRAME_W;
    canvas.height = FRAME_H;
    if (hasCameraSink(sink)) sink.sendCameraAttach();
    status = 'live';
    publish();
    timer = setInterval(async () => {
      if (!video || !canvas || video.readyState < 2) return;
      canvas.getContext('2d')?.drawImage(video, 0, 0, FRAME_W, FRAME_H);
      const jpeg = await encode(canvas);
      if (jpeg) injectFrame(device, sink, jpeg);
    }, FRAME_INTERVAL_MS);
  };

  publish();
  return {
    dispose() {
      if (status === 'live') stop();
      removeComponentCamera(componentId);
    },
  };
}
