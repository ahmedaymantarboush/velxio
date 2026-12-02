/**
 * What a board is running when its program came from a firmware file the
 * user uploaded (a ready-made .bin / .hex / .elf), not from code compiled
 * in the editor. Recorded on the BoardInstance so the UI can hide the code
 * editor and say exactly what is on the chip instead.
 */

/** One piece of the flash image, for the offsets list the UI shows. */
export interface FirmwareSegment {
  /** e.g. 'Bootloader', 'Partition table', 'App', 'Program'. */
  label: string;
  /** Flash/memory offset the piece starts at. */
  offset: number;
  /** Byte size when it is known; omitted for pieces whose size we did not measure. */
  size?: number;
}

export interface UploadedFirmwareInfo {
  /** Name of the file the user picked. */
  fileName: string;
  /** Size of that file on disk, in bytes (before any conversion). */
  fileSize: number;
  /** Detected container format. */
  format: 'hex' | 'bin' | 'elf';
  /**
   * ESP images only: 'merged' = a full flash image starting at offset 0;
   * 'app' = an app-only image placed at 0x10000 behind a stock bootloader.
   */
  imageKind?: 'merged' | 'app';
  /** ELF uploads: the architecture detected from the ELF header. */
  architectureName?: string;
  /** The image layout as offsets, best effort per format. */
  segments: FirmwareSegment[];
  /** When the file was loaded (Date.now()). */
  uploadedAt: number;
}
