/**
 * Camera modules the OSS boards carry themselves.
 *
 * A camera on the canvas is a part: the OV2640 part puts its SCCB twin on the
 * bus through the fabric and the tab pushes frames through the host-frame path.
 * A camera the BOARD carries has no part and no wires, so nothing in the tab
 * ever mentions it: the guest's camera driver probes address 0x30 on its SCCB
 * controller, finds nothing, and reports ESP_ERR_NOT_SUPPORTED (0x106) on a
 * board whose camera is plainly there.
 *
 * This table is what the start message fills that hole from: the bridge adds an
 * ov2640 sensor record for the board's own module, so the worker registers the
 * OV2640 twin on the right controller and the probe reads a real sensor ID.
 *
 * Pins are the board's own DVP wiring, kept here as documentation and for the
 * record: the pixel port itself is the QEMU camera peripheral's, fed by
 * Esp32Bridge.sendCameraFrame from the header's Camera toggle.
 */
import type { BoardKind } from '../types/board';

export interface BuiltInCamera {
  /** Sensor type the worker's SCCB twin answers as ('ov2640' | 'ov3660'). */
  type: 'ov2640' | 'ov3660';
  /** SCCB address of the sensor's control port (OV2640: 0x30, OV3660: 0x3C). */
  addr: number;
  /** I2C controller the SCCB sits on. The ESP32 camera driver's port 1. */
  bus: number;
  /** OV2640 PID low byte the twin answers at register 0x0A (OV3660: none). */
  pidLow?: number;
  /** DVP wiring, for the record. */
  pins: {
    xclk: number;
    sda: number;
    scl: number;
    vsync: number;
    href: number;
    pclk: number;
    d0: number[];
  };
}

export const OSS_BUILTIN_CAMERA: Partial<Record<BoardKind, BuiltInCamera>> = {
  // ESP32-CAM (AI-Thinker): SCCB on 26/27, DVP on 5,18,19,21,22,23,25,26,27,
  // 34,35,36,39. Its camera driver drives the SCCB over I2C port 0.
  'esp32-cam': {
    type: 'ov2640',
    addr: 0x30,
    bus: 0,
    pidLow: 0x42,
    pins: {
      xclk: 21,
      sda: 26,
      scl: 27,
      vsync: 25,
      href: 23,
      pclk: 22,
      d0: [5, 18, 19, 21, 36, 39, 34, 35],
    },
  },
  // ESP32-S3-CAM (Fut Electronics N16R8, 2x10 header): an OV3660 3 MP sensor
  // (SCCB 0x3C, ID 0x3660, hardware JPEG), not the OV2640 of the AI-Thinker
  // board. SCCB SDA 4 / SCL 5 on the S3's I2C port 1, DVP XCLK 15, VSYNC 6,
  // HREF 7, PCLK 13, D0-D7 on 11, 9, 8, 10, 12, 18, 17, 16.
  'esp32-s3-cam': {
    type: 'ov3660',
    addr: 0x3c,
    bus: 1,
    pins: {
      xclk: 15,
      sda: 4,
      scl: 5,
      vsync: 6,
      href: 7,
      pclk: 13,
      d0: [11, 9, 8, 10, 12, 18, 17, 16],
    },
  },
};

/** The board's own camera module, if it has one. */
export function getBuiltInCamera(kind: string): BuiltInCamera | undefined {
  return OSS_BUILTIN_CAMERA[kind as BoardKind];
}

/**
 * The record's pin. Sensors are keyed by pin inside the worker (that is how the
 * tab detaches one), and a board camera has no GPIO of its own to name, so it
 * takes an id above every real pad and every chip record.
 */
export const BUILTIN_CAMERA_PIN = 900001;
