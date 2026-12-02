/**
 * Renders what an uploaded ready-made firmware is: file name, size, format
 * and the image layout as offsets. Shown in the MCU configuration panel
 * (Board Options -> Firmware tab) and in the workspace panel that replaces
 * the code editor while an uploaded firmware is on the board.
 */
import { useTranslation } from 'react-i18next';
import type { UploadedFirmwareInfo } from '../../types/firmware';
import './FirmwareDetailsCard.css';

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

const fmtOffset = (n: number) => `0x${n.toString(16).toUpperCase()}`;

const FORMAT_LABELS: Record<UploadedFirmwareInfo['format'], string> = {
  bin: 'Binary (.bin)',
  hex: 'Intel HEX (.hex)',
  elf: 'ELF (.elf)',
};

export const FirmwareDetailsCard = ({ info }: { info: UploadedFirmwareInfo }) => {
  const { t } = useTranslation();
  return (
    <div className="fw-card" data-testid="firmware-details-card">
      <div className="fw-row">
        <span className="fw-label">{t('editor.firmware.file', 'File')}</span>
        <span className="fw-value fw-mono">{info.fileName}</span>
      </div>
      <div className="fw-row">
        <span className="fw-label">{t('editor.firmware.size', 'Size')}</span>
        <span className="fw-value">{fmtBytes(info.fileSize)}</span>
      </div>
      <div className="fw-row">
        <span className="fw-label">{t('editor.firmware.format', 'Format')}</span>
        <span className="fw-value">
          {FORMAT_LABELS[info.format]}
          {info.imageKind === 'merged' &&
            ` — ${t('editor.firmware.imageMerged', 'merged flash image')}`}
          {info.imageKind === 'app' &&
            ` — ${t('editor.firmware.imageApp', 'app image, stock bootloader added')}`}
          {info.architectureName ? ` — ${info.architectureName}` : ''}
        </span>
      </div>
      <div className="fw-row">
        <span className="fw-label">{t('editor.firmware.uploadedAt', 'Uploaded')}</span>
        <span className="fw-value">{new Date(info.uploadedAt).toLocaleString()}</span>
      </div>
      {info.segments.length > 0 && (
        <div className="fw-row fw-row-top">
          <span className="fw-label">{t('editor.firmware.offsets', 'Offsets')}</span>
          <table className="fw-table">
            <thead>
              <tr>
                <th>{t('editor.firmware.segment', 'Segment')}</th>
                <th>{t('editor.firmware.offset', 'Offset')}</th>
                <th>{t('editor.firmware.segmentSize', 'Size')}</th>
              </tr>
            </thead>
            <tbody>
              {info.segments.map((s, i) => (
                <tr key={`${s.offset}-${i}`}>
                  <td>{s.label}</td>
                  <td className="fw-mono">{fmtOffset(s.offset)}</td>
                  <td>{s.size !== undefined ? fmtBytes(s.size) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
