/**
 * FirmwareMultiUpload: the ESP-IDF build-set half of the Board Options
 * Firmware tab (ESP32 boards).
 *
 * idf.py build writes several files that belong at fixed flash offsets
 * (bootloader, partition table, app, maybe ota_data / a filesystem image).
 * The single-file button next to this component takes one ready-made image;
 * this one takes the build set, merges it into one flash image
 * (utils/firmwareLoader.readFirmwareParts) and runs that.
 *
 * The flow is two steps so offsets are never silent: after the files are
 * picked, each flashable .bin gets a row with its resolved offset — from a
 * flasher_args.json in the set (exact, from the build) or a name-based
 * guess — and the user can correct any of them before Upload. An .elf in
 * the set is not flashed; its function symbols feed the debug panel.
 * Intel HEX parts are refused (a hex carries its own base, which conflicts
 * with per-file offsets).
 */
import { useCallback, useRef, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { BoardKind } from '../../types/board';
import type { UploadedFirmwareInfo } from '../../types/firmware';
import {
  planFirmwareParts,
  readFirmwareParts,
  type FirmwarePartPlanEntry,
} from '../../utils/firmwareLoader';
import { espFamilyOf } from '../../utils/espFirmwareImage';
import type { FirmwareUploadNotice } from '../../hooks/useFirmwareUpload';
import { useSimulatorStore } from '../../store/useSimulatorStore';
import { useEditorStore } from '../../store/useEditorStore';
import { useDebugStore } from '../../store/useDebugStore';
import './FirmwareDetailsCard.css';
import './FirmwareMultiUpload.css';

export const FIRMWARE_PARTS_ACCEPT = '.bin,.json,.elf';

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/** Hex with optional 0x prefix; null when the text is not a clean offset. */
function parseOffsetText(text: string): number | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  const hex = t.startsWith('0x') ? t.slice(2) : t;
  if (!/^[0-9a-f]+$/.test(hex)) return null;
  const n = parseInt(hex, 16);
  return Number.isSafeInteger(n) ? n : null;
}

interface Props {
  boardId: string;
  boardKind: BoardKind;
}

export const FirmwareMultiUpload = ({ boardId, boardKind }: Props) => {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [files, setFiles] = useState<File[] | null>(null);
  const [plan, setPlan] = useState<FirmwarePartPlanEntry[] | null>(null);
  /** Editable offsets, hex text per bin file name. */
  const [offsets, setOffsets] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<FirmwareUploadNotice | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = useCallback(() => {
    setFiles(null);
    setPlan(null);
    setOffsets({});
  }, []);

  const pickFiles = useCallback(() => {
    inputRef.current?.click();
  }, []);

  const handleFiles = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const picked = e.target.files ? Array.from(e.target.files) : [];
      if (inputRef.current) inputRef.current.value = '';
      if (!picked.length) return;
      setBusy(true);
      setNotice(null);
      try {
        const nextPlan = await planFirmwareParts(picked, boardKind);
        const nextOffsets: Record<string, string> = {};
        for (const entry of nextPlan) {
          if (entry.role === 'bin' && entry.offset != null) {
            nextOffsets[entry.name] = `0x${entry.offset.toString(16)}`;
          }
        }
        setFiles(picked);
        setPlan(nextPlan);
        setOffsets(nextOffsets);
      } catch (err) {
        reset();
        setNotice({
          type: 'error',
          text: err instanceof Error ? err.message : 'Failed to read the selected files',
        });
      } finally {
        setBusy(false);
      }
    },
    [boardKind, reset],
  );

  const binRows = (plan ?? []).filter((p) => p.role === 'bin');
  const hasRefused = (plan ?? []).some((p) => p.role === 'hex' || p.role === 'other');
  const allOffsetsValid =
    binRows.length > 0 && binRows.every((p) => parseOffsetText(offsets[p.name] ?? '') != null);
  const canUpload = !!plan && allOffsetsValid && !hasRefused && !busy;

  const upload = useCallback(async () => {
    if (!files || !plan || !canUpload) return;
    const overrides: Record<string, number> = {};
    for (const entry of binRows) {
      const parsed = parseOffsetText(offsets[entry.name] ?? '');
      if (parsed != null) overrides[entry.name] = parsed;
    }
    setBusy(true);
    setNotice({ type: 'info', text: t('editor.boardOptions.firmwareMultiMerging', 'Merging firmware files...') });
    try {
      const result = await readFirmwareParts(files, boardKind, overrides);
      const flashNames = result.parts.map((p) => p.name);
      const info: UploadedFirmwareInfo = {
        fileName:
          flashNames.join(', ').length > 80
            ? t('editor.boardOptions.firmwareMultiFileName', '{{count}} ESP-IDF build files (merged)', {
                count: flashNames.length,
              })
            : flashNames.join(', '),
        // The merged image's size, as the success notice says; the sum of the
        // parts would leave out the gaps between them.
        fileSize: result.imageSize,
        format: 'bin',
        imageKind: 'merged',
        segments: result.parts.map((p) => ({ label: p.name, offset: p.offset, size: p.size })),
        uploadedAt: Date.now(),
      };
      useSimulatorStore.getState().compileBoardProgram(boardId, result.program, {
        uploadedFirmware: info,
      });
      // The program on the board changed: hand the debug panel the build's
      // symbols when an .elf came along, drop whatever it had otherwise.
      if (result.symbols.length > 0) {
        useDebugStore.getState().setSymbols(result.symbols, 'elf');
        useDebugStore.getState().setDataSymbols(result.dataSymbols);
      } else {
        useDebugStore.getState().clearSymbols();
      }
      useEditorStore.getState().markCompiled();
      setNotice({ type: 'success', text: result.message });
      reset();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to merge the firmware files',
      });
    } finally {
      setBusy(false);
    }
  }, [files, plan, canUpload, binRows, offsets, boardId, boardKind, reset, t]);

  const roleLabel = (entry: FirmwarePartPlanEntry): string => {
    switch (entry.role) {
      case 'flasher_args':
        return t('editor.boardOptions.firmwareMultiRoleArgs', 'offsets from the build');
      case 'elf':
        return entry.symbolCount
          ? t('editor.boardOptions.firmwareMultiRoleElf', 'debug symbols ({{count}} functions)', {
              count: entry.symbolCount,
            })
          : t('editor.boardOptions.firmwareMultiRoleElfEmpty', 'ELF, no symbols found');
      case 'hex':
        return t('editor.boardOptions.firmwareMultiRoleHex', 'Intel HEX — cannot be merged');
      default:
        return t('editor.boardOptions.firmwareMultiRoleOther', 'not used');
    }
  };

  // Multi-file merging is an ESP32-family flow (offsets, partition table);
  // other boards keep the single-file button only.
  if (!espFamilyOf(boardKind)) return null;

  return (
    <div className="fw-multi" data-testid="firmware-multi-upload">
      <input
        ref={inputRef}
        type="file"
        accept={FIRMWARE_PARTS_ACCEPT}
        multiple
        style={{ display: 'none' }}
        onChange={handleFiles}
      />
      <p className="fw-hint">
        {t(
          'editor.boardOptions.firmwareMultiHint',
          'ESP-IDF build? Pick the files "idf.py build" writes (bootloader .bin, partition-table .bin, app .bin). Add the build\'s flasher_args.json for exact offsets and its .elf for debugging.',
        )}
      </p>
      {!plan && (
        <div className="fw-actions">
          <button className="fw-btn" onClick={pickFiles} disabled={busy}>
            {t('editor.boardOptions.firmwareMultiPick', 'Upload ESP-IDF build files...')}
          </button>
        </div>
      )}
      {plan && (
        <>
          <table className="fw-table fw-multi-table">
            <thead>
              <tr>
                <th>{t('editor.firmware.file', 'File')}</th>
                <th>{t('editor.firmware.segmentSize', 'Size')}</th>
                <th>{t('editor.firmware.offset', 'Offset')}</th>
              </tr>
            </thead>
            <tbody>
              {plan.map((entry) => (
                <tr key={entry.name} className={entry.role !== 'bin' ? 'fw-multi-aux' : ''}>
                  <td className="fw-mono" title={entry.name}>
                    {entry.name}
                    {entry.role !== 'bin' && (
                      <span className="fw-multi-role"> — {roleLabel(entry)}</span>
                    )}
                  </td>
                  <td>{fmtBytes(entry.size)}</td>
                  <td>
                    {entry.role === 'bin' ? (
                      <input
                        className="fw-multi-offset"
                        value={offsets[entry.name] ?? ''}
                        placeholder="0x..."
                        onChange={(e) =>
                          setOffsets((prev) => ({ ...prev, [entry.name]: e.target.value }))
                        }
                      />
                    ) : (
                      ''
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {plan.some((p) => p.role === 'bin' && p.offsetSource === 'guess') && (
            <p className="fw-hint">
              {t(
                'editor.boardOptions.firmwareMultiGuessNote',
                'Offsets without a flasher_args.json are guessed from file names — check them against your build.',
              )}
            </p>
          )}
          <div className="fw-actions">
            <button className="fw-btn fw-btn-primary" onClick={upload} disabled={!canUpload}>
              {t('editor.boardOptions.firmwareMultiUpload', 'Merge and upload')}
            </button>
            <button className="fw-btn" onClick={reset} disabled={busy}>
              {t('editor.boardOptions.firmwareMultiCancel', 'Cancel')}
            </button>
          </div>
        </>
      )}
      {notice && (
        <p className={`fw-notice fw-notice-${notice.type}`}>{notice.text}</p>
      )}
    </div>
  );
};
