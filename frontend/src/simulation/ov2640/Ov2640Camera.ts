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
 * The capture itself lives in simulation/camera/hostCamera.ts: this file is the
 * seam between that adapter and the board, and it keeps the part's own buttons
 * (CAM / FILE on <velxio-ov2640>) and the header entry in step with it.
 *
 * What the frame reaches depends on the board (see Ov2640Part.ts):
 *   - a board that has no camera sink (AVR, RP2040, ESP32-S3 on the stock
 *     QEMU build) still gets the frame into the part (`device.frame`), but
 *     nothing in the guest can read pixels from it, so the part does not offer
 *     the buttons there at all;
 *   - a plain ESP32 QEMU board has the I2S0 camera peripheral behind the
 *     frame-push symbol;
 *   - an ESP32-S3 board with the LCD_CAM patch has the camera half of LCD_CAM.
 */
import { setComponentCamera, removeComponentCamera } from '../../lib/componentCameraRegistry';
import type { Ov2640 } from './Ov2640Model';
import {
  HostCamera,
  hostCameraLabel,
  clampFrameSize,
  OV2640_MAX_FRAME_BYTES as MAX_FRAME_BYTES,
  type CameraSize,
  type HostCameraEnv,
  type HostCameraMode,
  type HostCameraState,
} from '../camera/hostCamera';

/** Same bound and ladder as the camera adapter (QEMU walker, 32 KiB cap). */
export const OV2640_MAX_FRAME_BYTES = MAX_FRAME_BYTES;

/** What the sensor's registers hold when the guest has not set a size yet. */
const DEFAULT_W = 320;
const DEFAULT_H = 240;
const DEFAULT_FPS = 10;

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
  width = DEFAULT_W,
  height = DEFAULT_H,
): boolean {
  if (jpeg.byteLength === 0 || jpeg.byteLength > OV2640_MAX_FRAME_BYTES) return false;
  device.setFrame({ data: jpeg, width, height });
  if (hasCameraSink(sink)) sink.sendCameraFrame(jpeg, width, height);
  return true;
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

export interface Ov2640CameraOptions {
  /** The browser's camera and canvases, or fakes in a test. */
  env?: HostCameraEnv;
  /** Frames per second the capture loop runs at. */
  fps?: number;
  /** Label for the board header's camera toggle. */
  label?: string;
  /** The part's element: its CAM / FILE buttons drive this camera. */
  element?: HTMLElement;
  /** Called on every state change (also useful to a test). */
  onState?: (state: HostCameraState, label: string, mode: HostCameraMode) => void;
}

export interface Ov2640CameraHandle {
  host: HostCamera;
  readonly state: HostCameraState;
  readonly label: string;
  readonly mode: HostCameraMode;
  /** The CAM button: start the webcam, or stop it when it is what is live. */
  toggle(): Promise<void>;
  /** The FILE button: a still image as the sensor's signal. */
  setFile(file: Blob): Promise<boolean>;
  dispose(): void;
}

/** Register the header toggle and the element's buttons, and run the loop. */
export function attachOv2640Camera(
  componentId: string,
  device: Ov2640,
  sink: CameraSink | null,
  opts: Ov2640CameraOptions = {},
): Ov2640CameraHandle {
  const fps = opts.fps ?? DEFAULT_FPS;
  const host = new HostCamera({ size: () => sensorFrameSize(device), fps, env: opts.env });
  const element = opts.element ?? null;
  const headerLabel = opts.label ?? 'OV2640';
  let timer: ReturnType<typeof setInterval> | null = null;

  const stopLoop = (): void => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  const tick = async (): Promise<void> => {
    if (!host.enabled) return;
    const frame = await host.grab();
    if (frame) injectFrame(device, sink, frame.jpeg, frame.width, frame.height);
  };

  const startLoop = (): void => {
    if (timer) return;
    timer = setInterval(
      () => {
        void tick();
      },
      Math.max(20, Math.round(1000 / fps)),
    );
  };

  const publish = (): void => {
    const text = hostCameraLabel(host.state, host.mode);
    try {
      (
        element as unknown as { setHostCamera?: (s: string, l: string, m?: string) => void } | null
      )?.setHostCamera?.(host.state, text, host.mode);
    } catch {
      /* headless */
    }
    setComponentCamera(componentId, {
      label: headerLabel,
      status: host.state === 'on' ? 'live' : host.state === 'error' ? 'error' : 'off',
      reason: host.reason || undefined,
      toggle: () => void handle.toggle(),
    });
    opts.onState?.(host.state, text, host.mode);
  };

  const stop = (): void => {
    stopLoop();
    host.disable();
    if (hasCameraSink(sink)) sink.sendCameraDetach();
    device.setFrame(null);
    publish();
  };

  const toggle = async (): Promise<void> => {
    if (host.enabled && host.mode === 'webcam') {
      stop();
      return;
    }
    host.setMode('webcam');
    const ok = await host.enable();
    if (!ok) {
      publish();
      return;
    }
    if (hasCameraSink(sink)) sink.sendCameraAttach();
    startLoop();
    publish();
  };

  const setFile = async (file: Blob): Promise<boolean> => {
    const ok = await host.setFile(file);
    if (!ok) {
      publish();
      return false;
    }
    if (hasCameraSink(sink)) sink.sendCameraAttach();
    startLoop();
    publish();
    return true;
  };

  const onToggle = (): void => {
    void toggle();
  };
  const onFile = (e: Event): void => {
    const file = (e as CustomEvent<{ file?: Blob }>).detail?.file;
    if (file) void setFile(file);
  };
  element?.addEventListener?.('host-camera-toggle', onToggle);
  element?.addEventListener?.('host-camera-file', onFile as EventListener);

  const handle: Ov2640CameraHandle = {
    host,
    get state() {
      return host.state;
    },
    get label() {
      return hostCameraLabel(host.state, host.mode);
    },
    get mode() {
      return host.mode;
    },
    toggle,
    setFile,
    dispose() {
      stopLoop();
      element?.removeEventListener?.('host-camera-toggle', onToggle);
      element?.removeEventListener?.('host-camera-file', onFile as EventListener);
      const wasOn = host.enabled;
      host.disable();
      if (wasOn && hasCameraSink(sink)) sink.sendCameraDetach();
      device.setFrame(null);
      removeComponentCamera(componentId);
    },
  };

  publish();
  return handle;
}
