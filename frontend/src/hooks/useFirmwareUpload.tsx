/**
 * Shared "upload a ready-made firmware file" flow, used by the MCU
 * configuration panel (Board Options -> Firmware tab) and the firmware
 * workspace panel that replaces the code editor while an uploaded firmware
 * is on the board. The toolbar's File-menu entry keeps its own copy for the
 * boards the panel does not cover (non-ESP32).
 */
import { useCallback, useRef, useState, type ChangeEvent } from 'react';
import { boardDisplayName, type BoardKind } from '../types/board';
import type { UploadedFirmwareInfo } from '../types/firmware';
import { readFirmwareFile } from '../utils/firmwareLoader';
import { wifiSsidNoteFor } from '../utils/firmwareWifiNote';
import { useEditorStore } from '../store/useEditorStore';
import { useSimulatorStore } from '../store/useSimulatorStore';
import { useDebugStore } from '../store/useDebugStore';

export interface FirmwareUploadNotice {
  type: 'success' | 'error' | 'info';
  text: string;
}

export const FIRMWARE_FILE_ACCEPT = '.hex,.bin,.elf,.ihex';

export function useFirmwareUpload(boardId: string, boardKind: BoardKind) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [notice, setNotice] = useState<FirmwareUploadNotice | null>(null);
  const [busy, setBusy] = useState(false);

  const pickFile = useCallback(() => {
    inputRef.current?.click();
  }, []);

  const handleFile = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (inputRef.current) inputRef.current.value = '';
      if (!file) return;

      setBusy(true);
      setNotice({ type: 'info', text: `Loading firmware: ${file.name}...` });
      try {
        const result = await readFirmwareFile(file, boardKind);
        const notes: string[] = [];

        // Architecture mismatch warning for ELF files: the binary loads
        // anyway, but say what was detected.
        if (result.elfInfo?.suggestedBoard && result.elfInfo.suggestedBoard !== boardKind) {
          const sim = useSimulatorStore.getState();
          const board = sim.boards.find((b) => b.id === boardId);
          notes.push(
            `Detected ${result.elfInfo.architectureName} architecture, current board is ${
              board ? boardDisplayName(board) : boardKind
            }. Loaded anyway.`,
          );
        }

        // A binary built elsewhere never had its WiFi SSID rewritten for the
        // emulated networks; surface the note once (see the toolbar's copy of
        // this flow for the full rationale, issue #270).
        const note = await wifiSsidNoteFor(file);
        if (note) notes.push(note);

        const info: UploadedFirmwareInfo = {
          fileName: file.name,
          fileSize: file.size,
          format: result.format,
          imageKind: result.imageKind,
          architectureName: result.elfInfo?.architectureName,
          segments: result.segments ?? [],
          uploadedAt: Date.now(),
        };
        useSimulatorStore.getState().compileBoardProgram(boardId, result.program, {
          uploadedFirmware: info,
        });
        // The program on the board changed and a single firmware file has no
        // symbols: whatever the debug panel held is stale now.
        useDebugStore.getState().clearSymbols();
        useEditorStore.getState().markCompiled();

        setNotice({
          type: 'success',
          text: [result.message, ...notes].join(' '),
        });
      } catch (err) {
        setNotice({
          type: 'error',
          text: err instanceof Error ? err.message : 'Failed to load firmware',
        });
      } finally {
        setBusy(false);
      }
    },
    [boardId, boardKind],
  );

  const fileInput = (
    <input
      ref={inputRef}
      type="file"
      accept={FIRMWARE_FILE_ACCEPT}
      style={{ display: 'none' }}
      onChange={handleFile}
    />
  );

  return { pickFile, fileInput, notice, busy, setNotice };
}
