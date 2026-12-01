/**
 * sdCardFiles.ts — assemble the microSD card's FAT16 image from the files that
 * should live on it.
 *
 * Two sources, matching the Wokwi model:
 *   - FREE: the project's workspace files are auto-copied (text sources, etc.).
 *   - PAID: user-uploaded files (binaries included) from the "SD Card" panel.
 *
 * Uploaded files win over a project file of the same name. The result is a
 * Uint8Array disk image handed to the `microsd-card` simulation part via
 * `element.sdImageData`.
 */
import { isProjectOnlyFile } from './projectOnlyFiles';
import { buildFat16Image, normalizeSdPath, type SdFile, type BuildFatOptions } from './fatImage';

export interface WorkspaceFileLike {
  name: string;
  content: string;
}

/** An uploaded SD file as persisted on the component (`properties.sdFiles`). */
export interface UploadedSdFile {
  /** Path on the card, '/'-separated ("MUSIC/tracklist.txt"); a folder
   *  upload keeps its tree this way. Plain names land in the root. */
  name: string;
  /** Base64 of the raw bytes (binaries included). */
  contentB64: string;
}

/** Max total size of uploaded files — matches the FAT16 volume (Wokwi ~8 MB). */
export const SD_UPLOAD_MAX_BYTES = 8 * 1024 * 1024;

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** Decode the persisted `properties.sdFiles` into builder-ready SdFile[]. */
export function decodeSdFiles(raw: unknown): SdFile[] {
  if (!Array.isArray(raw)) return [];
  const out: SdFile[] = [];
  for (const e of raw) {
    if (e && typeof e.name === 'string' && typeof e.contentB64 === 'string') {
      const name = normalizeSdPath(e.name);
      if (!name) continue;
      try {
        out.push({ name, data: b64ToBytes(e.contentB64) });
      } catch {
        /* skip malformed entry */
      }
    }
  }
  return out;
}

/** Source files never land on the card: on real hardware your code lives in
 *  flash, not on the microSD, and a sketch listing the card should see its
 *  DATA (csv, json, txt, wav...), not its own source. Uploads are exempt —
 *  an explicit upload always lands, whatever its extension. */
const SD_EXCLUDED_SOURCES = /\.(ino|h|hpp|c|cpp|py)$/i;

/**
 * Build the SD image from the project workspace files (auto-copied, free) plus
 * any uploaded files (paid). Uploaded files override same-named project files.
 */
export function buildProjectSdImage(
  workspaceFiles: WorkspaceFileLike[],
  uploaded: SdFile[] = [],
  opts?: BuildFatOptions,
): Uint8Array {
  // Keyed by normalised, case-folded PATH: FAT is case-insensitive and
  // "MUSIC/a.txt" and "music/a.txt" are the same file.
  const byName = new Map<string, SdFile>();
  for (const f of workspaceFiles) {
    if (SD_EXCLUDED_SOURCES.test(f.name) || isProjectOnlyFile(f.name)) continue;
    const name = normalizeSdPath(f.name);
    if (!name) continue;
    byName.set(name.toLowerCase(), { name, data: new TextEncoder().encode(f.content) });
  }
  for (const f of uploaded) {
    const name = normalizeSdPath(f.name);
    if (!name) continue;
    byName.set(name.toLowerCase(), { name, data: f.data });
  }
  const files = [...byName.values()];
  // Size the volume to what the card actually holds instead of always 8 MB.
  // The image travels to the worker as base64 inside the start message, and a
  // fixed 8 MB card (11 MB of base64) next to a 4 MB ESP32-S3 firmware went
  // past the server's 16 MB WebSocket message cap: the socket closed and the
  // board never started at all (esp32-s3-cam, whose built-in SDMMC slot builds
  // an image on every start, silently refused to run). 1 MB holds a normal
  // project's data with room to spare; a card that needs more gets the next
  // megabyte up to the old 8 MB ceiling. The floor is 4 MB because FAT16 needs
  // 4085 clusters and this builder uses one sector per cluster: below that the
  // volume is not a FAT16 card at all and the build throws.
  let volumeBytes = opts?.volumeBytes;
  if (volumeBytes === undefined) {
    const mib = 1024 * 1024;
    const need = files.reduce((n, f) => n + f.data.length, 0);
    volumeBytes = Math.min(8 * mib, Math.max(4 * mib, Math.ceil((need + 256 * 1024) / mib) * mib));
  }
  return buildFat16Image(files, { ...opts, volumeBytes });
}

/**
 * The SD files an example board ships, as the board stores them. Inline files
 * pass through; a file named by `url` is fetched (a binary too big to sit in
 * the bundle, like the MP3s of a music player example). A file that cannot be
 * fetched is left off the card and reported, so one missing asset costs that
 * file and not the whole example.
 */
export async function resolveExampleSdFiles(
  files: ReadonlyArray<{ name: string; contentB64?: string; url?: string }> | undefined,
  fetcher: (url: string) => Promise<Response> = (url) => fetch(url),
): Promise<Array<{ name: string; contentB64: string }>> {
  if (!files?.length) return [];
  const out = await Promise.all(
    files.map(async (f) => {
      if (typeof f.contentB64 === 'string') return { name: f.name, contentB64: f.contentB64 };
      if (!f.url) return null;
      try {
        const r = await fetcher(f.url);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return { name: f.name, contentB64: bytesToB64(new Uint8Array(await r.arrayBuffer())) };
      } catch (e) {
        console.warn(`[sd] example file ${f.name} (${f.url}) could not be fetched:`, e);
        return null;
      }
    }),
  );
  return out.filter((f): f is { name: string; contentB64: string } => f !== null);
}

/**
 * An example's parts with their card files resolved: a part that carries its
 * own microSD (`properties.sdFiles`, what the SD Card panel persists) may name
 * a file by `url` exactly as a board's built-in slot does. Parts with nothing
 * to fetch come back as they are.
 */
export async function resolveExamplePartSdFiles<
  T extends { properties?: Record<string, unknown> },
>(
  parts: ReadonlyArray<T> | undefined,
  fetcher: (url: string) => Promise<Response> = (url) => fetch(url),
): Promise<T[]> {
  return Promise.all(
    (parts ?? []).map(async (part) => {
      const files = part.properties?.sdFiles;
      if (!Array.isArray(files) || !files.some((f) => f && typeof f.url === 'string')) return part;
      const sdFiles = await resolveExampleSdFiles(files, fetcher);
      return { ...part, properties: { ...part.properties, sdFiles } };
    }),
  );
}
