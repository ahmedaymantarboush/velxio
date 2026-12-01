/**
 * microSD slots the OSS boards carry themselves. An overlay board declares its
 * own through ProBoardDef.builtInSd; the two OSS camera boards have no def, so
 * their slots are here.
 *
 * ESP32-CAM (AI-Thinker): the slot is wired for the SD_MMC host, DAT0 = 2,
 * DAT1 = 4, DAT2 = 12, DAT3 = 13, CMD = 15, CLK = 14. Card-side SPI mode uses
 * the same copper: CLK = 14, MOSI(CMD) = 15, MISO(DAT0) = 2, CS(DAT3) = 13 (the
 * well-known `SPI.begin(14, 2, 15, 13); SD.begin(13)` recipe). Only that SPI
 * view is modelled; the SD_MMC host itself is not (QEMU has no SDMMC host).
 *
 * ESP32-S3-CAM N16R8 (Fut Electronics): SD_MMC 1-bit (store page: "1-bit SDIO"),
 * CMD = 38, CLK = 39, D0 = 40 (the pins of the same board family in
 * prusa3d/Prusa-Firmware-ESP32-Cam module_ESP32-S3-CAM.h; the Fut page gives no
 * GPIOs for the card). Those pads are on the header too. DAT3 is not a fixed GPIO, so
 * the card cannot be driven in SPI mode: declared `sdmmc`.
 */
import type { BoardKind } from '../types/board';
import { getProBoard, type BuiltInSdSlot } from './proBoardRegistry';

export const OSS_BUILTIN_SD: Partial<Record<BoardKind, BuiltInSdSlot>> = {
  'esp32-cam': { bus: 'spi', csPin: 13, sck: 14, mosi: 15, miso: 2 },
  'esp32-s3-cam': { bus: 'sdmmc' },
};

/** The board's own microSD slot (overlay def first, then the OSS table). */
export function getBuiltInSd(kind: string): BuiltInSdSlot | undefined {
  return getProBoard(kind)?.builtInSd ?? OSS_BUILTIN_SD[kind as BoardKind];
}
