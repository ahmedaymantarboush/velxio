/**
 * Replaces the code editor (and file explorer) while the active board runs
 * a ready-made firmware file the user uploaded: there is no project code
 * behind what the chip executes, so showing one would lie. Shows exactly
 * what is on the chip (name, size, offsets) and the way back.
 */
import { useTranslation } from 'react-i18next';
import { useSimulatorStore } from '../../store/useSimulatorStore';
import { boardDisplayName } from '../../types/board';
import { useFirmwareUpload } from '../../hooks/useFirmwareUpload';
import { FirmwareDetailsCard } from './FirmwareDetailsCard';
import './FirmwareWorkspacePanel.css';

export const FirmwareWorkspacePanel = () => {
  const { t } = useTranslation();
  const board = useSimulatorStore(
    (s) => s.boards.find((b) => b.id === s.activeBoardId) ?? null,
  );
  const clearUploadedFirmware = useSimulatorStore((s) => s.clearUploadedFirmware);
  // The parent only renders this panel for a board WITH uploadedFirmware;
  // the hook still needs a stable board identity, so fall back inertly.
  const upload = useFirmwareUpload(board?.id ?? '', board?.boardKind ?? 'esp32-s3');

  if (!board?.uploadedFirmware) return null;
  const info = board.uploadedFirmware;

  return (
    <div className="fw-workspace" data-testid="firmware-workspace">
      <div className="fw-workspace-inner">
        <div className="fw-workspace-badge">
          <svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="6" y="6" width="12" height="12" rx="2" />
            <path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" />
          </svg>
        </div>
        <h2 className="fw-workspace-title">
          {t('editor.firmware.runningTitle', 'Running ready-made firmware')}
        </h2>
        <p className="fw-workspace-sub">
          {t(
            'editor.firmware.runningSub',
            '{{board}} is executing the uploaded firmware file as-is. The code editor is hidden because this firmware did not come from the project code.',
            { board: boardDisplayName(board) },
          )}
        </p>
        {upload.fileInput}
        <FirmwareDetailsCard info={info} />
        <div className="fw-actions">
          <button
            className="fw-btn fw-btn-primary"
            onClick={upload.pickFile}
            disabled={upload.busy}
          >
            {t('editor.firmware.uploadDifferent', 'Upload a different file...')}
          </button>
          <button className="fw-btn" onClick={() => clearUploadedFirmware(board.id)}>
            {t('editor.firmware.backToCode', 'Back to code')}
          </button>
        </div>
        {upload.notice && (
          <p className={`fw-notice fw-notice-${upload.notice.type}`}>{upload.notice.text}</p>
        )}
        <p className="fw-hint">
          {t(
            'editor.firmware.runningHint',
            'Run starts this firmware. Compiling your code (or "Back to code" and Run) replaces it. The same actions live in the board\'s configuration: right-click the board > Board Options > Firmware.',
          )}
        </p>
      </div>
    </div>
  );
};
