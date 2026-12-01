/**
 * hostCamera.ts: the piece that puts the OV2640 on the machine the user is
 * sitting at.
 *
 * WHAT WAS MISSING. The OV2640 answered SCCB and, on a board with the
 * host-frame path, took JPEGs from the browser's webcam; but the part had no
 * switch of its own (the only way in was the board header's camera toggle), it
 * asked the webcam for 320x240 whatever size the guest had programmed into the
 * sensor, and there was no way to feed it a still image. A sketch that selected
 * VGA got a QVGA frame, and a user with no webcam had nothing to try.
 *
 * WHAT THIS IS. One adapter, inert until the user turns it on:
 *
 *   HostCamera  turns the machine's webcam (or a test image file the user
 *               picked) into the frames the sensor's DVP port would carry: one
 *               grab() is one frame, encoded at the resolution the guest
 *               programmed into ZMOW/ZMOH/ZMHH and kept inside the byte budget
 *               the guest's frame buffer has.
 *
 * WHY THE USER'S CLICK IS THE SWITCH. Browsers only open a camera from a
 * gesture, so the element's own button is the permission prompt as well as the
 * switch: nothing here runs on attach, and a part merely placed on the canvas
 * never touches the machine's camera.
 *
 * SIZES AND BUDGET. The frame is captured at the sensor's configured output
 * size (the same registers the SCCB model decodes), so a sketch that selects
 * VGA really gets 640x480. The QEMU walker hands the guest at most ~32 KiB per
 * frame, so the encoder walks a quality ladder and, when even the lowest
 * quality overflows, downscales; a frame that still does not fit is dropped
 * rather than truncated, because half a JPEG decodes to half an image.
 *
 * WHAT IT DOES NOT DO. The host path carries JPEG only (the sensor's RGB565 /
 * YUV422 output would need a converter in the LCD_CAM model), so a guest that
 * selected a raw format still receives JPEG bytes; and the sensor model does
 * not re-encode, it only holds the frame.
 */

export type HostCameraState = 'off' | 'starting' | 'on' | 'error';

/** Where the frames come from: the machine's camera, or a test image file. */
export type HostCameraMode = 'webcam' | 'file';

/**
 * The largest JPEG the guest's frame buffer takes. The ESP32-CAM walker
 * delivers ~32 KiB per frame; 23000 leaves room for the EOI the walker adds
 * and for the S3 driver's tighter allocation (see useWebcamFrames).
 */
export const OV2640_MAX_FRAME_BYTES = 23000;

/** The first quality that fits under the budget wins. */
export const QUALITY_LADDER = [0.6, 0.5, 0.4, 0.3, 0.2, 0.1] as const;

/** Tried in turn when even the lowest quality is over the budget. */
export const SCALE_LADDER = [0.75, 0.5, 0.375, 0.25] as const;

/** The sensor's own limits (OV2640 datasheet: UXGA is the largest output). */
export const FRAME_MAX_WIDTH = 1600;
export const FRAME_MAX_HEIGHT = 1200;
export const FRAME_MIN_SIDE = 32;

export interface CameraSize {
  width: number;
  height: number;
}

/** The sensor size, held inside what the chip and the host path can do. */
export function clampFrameSize(size: CameraSize): CameraSize {
  const clamp = (v: number, max: number): number => {
    const n = Math.round(Number.isFinite(v) ? v : 0);
    return Math.max(FRAME_MIN_SIDE, Math.min(max, n));
  };
  return {
    width: clamp(size.width, FRAME_MAX_WIDTH),
    height: clamp(size.height, FRAME_MAX_HEIGHT),
  };
}

/** A canvas the camera draws into and encodes: the browser's, or a test's. */
export interface CameraCanvas {
  readonly width: number;
  readonly height: number;
  /** The drawable another canvas takes as its source (a downscale step). */
  readonly source: unknown;
  drawImage(src: unknown, dx: number, dy: number, dw: number, dh: number): void;
  /** JPEG bytes at `quality` (0..1), or null when the encoder refused. */
  encodeJpeg(quality: number): Promise<Uint8Array | null>;
}

/** What the adapter is allowed to use. Tests hand in fakes; browsers get the globals. */
export interface HostCameraEnv {
  /** navigator.mediaDevices.getUserMedia, or null where there is none. */
  getUserMedia: ((constraints: MediaStreamConstraints) => Promise<MediaStream>) | null;
  /** A <video> the stream can play into, or null outside a document. */
  createVideo: (() => HTMLVideoElement | null) | null;
  /** A canvas of exactly this size, or null where there is none. */
  createCanvas: ((width: number, height: number) => CameraCanvas | null) | null;
  /** Decode a picked image into something drawImage accepts, or null. */
  decodeImage: ((file: Blob) => Promise<unknown | null>) | null;
}

function wrapCanvas(canvas: HTMLCanvasElement, width: number, height: number): CameraCanvas {
  canvas.width = width;
  canvas.height = height;
  return {
    width,
    height,
    source: canvas,
    drawImage(src, dx, dy, dw, dh) {
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.drawImage(src as CanvasImageSource, dx, dy, dw, dh);
    },
    encodeJpeg(quality) {
      return new Promise((resolve) => {
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              resolve(null);
              return;
            }
            void blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)));
          },
          'image/jpeg',
          quality,
        );
      });
    },
  };
}

/** The globals this browser offers, or nulls where it offers none (jsdom, SSR). */
export function browserCameraEnv(): HostCameraEnv {
  const g = globalThis as unknown as {
    navigator?: {
      mediaDevices?: { getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream> };
    };
    document?: Document;
    Image?: new () => HTMLImageElement;
    createImageBitmap?: (file: Blob) => Promise<ImageBitmap>;
    URL?: typeof URL;
  };
  const gum = g.navigator?.mediaDevices?.getUserMedia;
  const doc = g.document;
  const decode = (file: Blob): Promise<unknown | null> => {
    if (typeof g.createImageBitmap === 'function') return g.createImageBitmap(file);
    const ImageCtor = g.Image;
    if (!ImageCtor || !g.URL) return Promise.resolve(null);
    return new Promise((resolve) => {
      const url = g.URL!.createObjectURL(file);
      const img = new ImageCtor();
      img.onload = () => {
        g.URL!.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        g.URL!.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    });
  };
  return {
    getUserMedia: gum ? (c) => gum.call(g.navigator!.mediaDevices, c) : null,
    createVideo: doc
      ? () => {
          const video = doc.createElement('video');
          video.muted = true;
          video.playsInline = true;
          return video;
        }
      : null,
    createCanvas: doc ? (w, h) => wrapCanvas(doc.createElement('canvas'), w, h) : null,
    decodeImage: typeof g.createImageBitmap === 'function' || (g.Image && g.URL) ? decode : null,
  };
}

export interface HostCameraOptions {
  /** The resolution the guest programmed, read again before every frame. */
  size: () => CameraSize;
  /** Capture rate the part's loop runs at. */
  fps?: number;
  /** The largest JPEG the guest takes. */
  maxBytes?: number;
  env?: HostCameraEnv;
}

export interface HostCameraFrame {
  jpeg: Uint8Array;
  /** The size actually encoded: the sensor's, unless it had to be downscaled. */
  width: number;
  height: number;
  quality: number;
  downscaled: boolean;
}

export class HostCamera {
  state: HostCameraState = 'off';
  /** Why it is not running, when state is 'error'. */
  reason = '';
  mode: HostCameraMode = 'webcam';
  /** Frames actually encoded, and what the last one cost. */
  frames = 0;
  lastBytes = 0;
  lastQuality = 0;
  lastDownscaled = false;

  private env: HostCameraEnv;
  private sizeOf: () => CameraSize;
  private fps: number;
  private maxBytes: number;
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private image: unknown | null = null;
  private canvas: CameraCanvas | null = null;
  private scratch: CameraCanvas | null = null;

  constructor(opts: HostCameraOptions) {
    this.env = opts.env ?? browserCameraEnv();
    this.sizeOf = opts.size;
    this.fps = Math.max(1, Math.min(30, opts.fps ?? 10));
    this.maxBytes = opts.maxBytes ?? OV2640_MAX_FRAME_BYTES;
  }

  get enabled(): boolean {
    return this.state === 'on';
  }

  /** The size the next frame will be captured at. */
  get size(): CameraSize {
    return clampFrameSize(this.sizeOf());
  }

  /** Open the camera, or take the image already picked. Call from a gesture. */
  async enable(): Promise<boolean> {
    if (this.state === 'on') return true;
    if (this.mode === 'file') {
      if (!this.image) {
        this.state = 'error';
        this.reason = 'no-image';
        return false;
      }
      this.state = 'on';
      this.reason = '';
      return true;
    }
    if (!this.env.getUserMedia || !this.env.createVideo) {
      this.state = 'error';
      this.reason = 'no-camera';
      return false;
    }
    this.state = 'starting';
    try {
      const { width, height } = this.size;
      const stream = await this.env.getUserMedia({
        video: {
          width: { ideal: width },
          height: { ideal: height },
          frameRate: { ideal: this.fps },
        },
        audio: false,
      });
      const video = this.env.createVideo();
      if (!video) {
        stream.getTracks().forEach((t) => t.stop());
        this.state = 'error';
        this.reason = 'no-video-element';
        return false;
      }
      video.srcObject = stream;
      try {
        await video.play();
      } catch {
        /* the first grab that finds frames ready proceeds */
      }
      this.stream = stream;
      this.video = video;
      this.state = 'on';
      this.reason = '';
      return true;
    } catch (e) {
      const name = (e as { name?: string }).name;
      this.state = 'error';
      this.reason =
        name === 'NotAllowedError'
          ? 'camera-denied'
          : name === 'NotFoundError'
            ? 'no-camera'
            : 'camera-failed';
      return false;
    }
  }

  /** Stop the camera and release the stream. */
  disable(): void {
    this.stopStream();
    this.state = 'off';
    this.reason = '';
  }

  /** Switch source. A webcam stream is released; the image is kept. */
  setMode(mode: HostCameraMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    if (mode === 'file') {
      this.stopStream();
      this.state = this.image ? 'on' : 'off';
      this.reason = '';
    } else {
      this.state = 'off';
      this.reason = '';
    }
  }

  /** Take an image the user picked as the sensor's signal. */
  async setFile(file: Blob): Promise<boolean> {
    const decode = this.env.decodeImage;
    if (!decode) {
      this.state = 'error';
      this.reason = 'no-image-decoder';
      return false;
    }
    try {
      const image = await decode(file);
      if (!image) throw new Error('decode-failed');
      this.stopStream();
      this.image = image;
      this.mode = 'file';
      this.state = 'on';
      this.reason = '';
      return true;
    } catch (e) {
      this.state = 'error';
      this.reason =
        e instanceof Error && e.message === 'decode-failed' ? 'decode-failed' : 'decode-failed';
      return false;
    }
  }

  /**
   * One frame, or null when the camera is off, the source has nothing yet, or
   * no encoding fits the budget.
   */
  async grab(): Promise<HostCameraFrame | null> {
    if (this.state !== 'on') return null;
    const source = this.mode === 'file' ? this.image : this.video;
    if (!source) return null;
    if (this.mode === 'webcam' && (!this.video || this.video.readyState < 2)) return null;
    const { width, height } = this.size;
    const canvas = this.canvasFor(width, height);
    if (!canvas) return null;
    canvas.drawImage(source, 0, 0, width, height);
    const encoded = await this.encodeBounded(canvas, width, height);
    if (!encoded) return null;
    this.frames += 1;
    this.lastBytes = encoded.jpeg.byteLength;
    this.lastQuality = encoded.quality;
    this.lastDownscaled = encoded.downscaled;
    return encoded;
  }

  /** Walk the quality ladder, then the scale ladder, until the frame fits. */
  private async encodeBounded(
    canvas: CameraCanvas,
    width: number,
    height: number,
  ): Promise<HostCameraFrame | null> {
    for (const quality of QUALITY_LADDER) {
      const jpeg = await canvas.encodeJpeg(quality);
      if (jpeg && jpeg.byteLength > 0 && jpeg.byteLength <= this.maxBytes) {
        return { jpeg, width, height, quality, downscaled: false };
      }
    }
    for (const scale of SCALE_LADDER) {
      const w = Math.max(FRAME_MIN_SIDE, Math.round(width * scale));
      const h = Math.max(FRAME_MIN_SIDE, Math.round(height * scale));
      if (w >= width && h >= height) continue;
      const small = this.scratchFor(w, h);
      if (!small) return null;
      small.drawImage(canvas.source, 0, 0, w, h);
      for (const quality of QUALITY_LADDER) {
        const jpeg = await small.encodeJpeg(quality);
        if (jpeg && jpeg.byteLength > 0 && jpeg.byteLength <= this.maxBytes) {
          return { jpeg, width: w, height: h, quality, downscaled: true };
        }
      }
    }
    return null;
  }

  private canvasFor(width: number, height: number): CameraCanvas | null {
    if (this.canvas && this.canvas.width === width && this.canvas.height === height)
      return this.canvas;
    this.canvas = this.env.createCanvas ? this.env.createCanvas(width, height) : null;
    return this.canvas;
  }

  private scratchFor(width: number, height: number): CameraCanvas | null {
    if (this.scratch && this.scratch.width === width && this.scratch.height === height)
      return this.scratch;
    this.scratch = this.env.createCanvas ? this.env.createCanvas(width, height) : null;
    return this.scratch;
  }

  private stopStream(): void {
    const stream = this.stream;
    const video = this.video;
    this.stream = null;
    this.video = null;
    try {
      video?.pause?.();
      if (video) video.srcObject = null;
    } catch {
      /* already gone */
    }
    try {
      stream?.getTracks().forEach((t) => t.stop());
    } catch {
      /* already stopped */
    }
  }
}

/** A label for the part's button, from the adapter's state. */
export function hostCameraLabel(state: HostCameraState, mode: HostCameraMode): string {
  if (state === 'on') return mode === 'file' ? 'FILE' : 'CAM';
  if (state === 'starting') return '...';
  if (state === 'error') return 'ERR';
  return 'CAM';
}
