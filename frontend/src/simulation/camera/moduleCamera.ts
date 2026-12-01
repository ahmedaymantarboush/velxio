/**
 * The host-frame path a camera MODULE part shares: the sensor's frame size
 * drives the capture, the frame goes into the part and out to the board's
 * camera sink, and the part's CAM / FILE buttons plus the canvas header toggle
 * drive the capture.
 *
 * One implementation for every module, because the mechanics do not depend on
 * the chip: the OV2640 (simulation/ov2640) and the OV3660
 * (simulation/ov3660) differ only in which registers say how big the frame is
 * and in their byte budget, and both hand their frames to the same ESP32
 * host-frame injection (Esp32Bridge.sendCameraAttach / sendCameraFrame /
 * sendCameraDetach -> the QEMU camera peripheral).
 */
import { setComponentCamera, removeComponentCamera } from '../../lib/componentCameraRegistry';
import {
  HostCamera,
  hostCameraLabel,
  type CameraSize,
  type HostCameraEnv,
  type HostCameraMode,
  type HostCameraState,
} from './hostCamera';

/** What a board's bridge offers a camera module (the ESP32 family has it). */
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

/** The part side of the frame path: it keeps the last frame for its own view. */
export interface FrameTarget {
  setFrame(frame: { data: Uint8Array; width: number; height: number } | null): void;
}

/** Deliver one JPEG to the part and, when the board has a sink, to the guest. */
export function injectFrame(
  device: FrameTarget,
  sink: CameraSink | null,
  jpeg: Uint8Array,
  width: number,
  height: number,
  maxBytes: number,
): boolean {
  if (jpeg.byteLength === 0 || jpeg.byteLength > maxBytes) return false;
  device.setFrame({ data: jpeg, width, height });
  if (hasCameraSink(sink)) sink.sendCameraFrame(jpeg, width, height);
  return true;
}

export interface ModuleCameraOptions {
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
  /** The frame size the guest programmed into the sensor, in pixels. */
  size: () => CameraSize;
  /** Largest JPEG the frame path accepts (the QEMU walker's bound). */
  maxBytes: number;
}

export interface ModuleCameraHandle {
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

const DEFAULT_FPS = 10;

/** Register the header toggle and the element's buttons, and run the loop. */
export function attachModuleCamera(
  componentId: string,
  device: FrameTarget,
  sink: CameraSink | null,
  opts: ModuleCameraOptions,
): ModuleCameraHandle {
  const fps = opts.fps ?? DEFAULT_FPS;
  const host = new HostCamera({ size: opts.size, fps, env: opts.env });
  const element = opts.element ?? null;
  const headerLabel = opts.label ?? 'Camera';
  let timer: ReturnType<typeof setInterval> | null = null;

  const stopLoop = (): void => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  const tick = async (): Promise<void> => {
    if (!host.enabled) return;
    const frame = await host.grab();
    if (frame) {
      injectFrame(device, sink, frame.jpeg, frame.width, frame.height, opts.maxBytes);
    }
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

  const handle: ModuleCameraHandle = {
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
