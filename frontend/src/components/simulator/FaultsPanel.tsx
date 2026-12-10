/**
 * Faults panel: the findings from the last circuit verification, kept visible.
 *
 * The verifier already produces typed findings on every Run (short circuit, LED
 * overcurrent, reverse polarity, power short, …) and they were consumed by the
 * confirm modal and dropped. This shows them afterwards, with two things the
 * modal never had to say: how old they are, and whether the circuit has changed
 * since - findings from a circuit that has since been edited are history, not
 * the current state, and showing them as current is the same defect as a stale
 * flash image.
 *
 * No thresholds are computed here. Every row is a finding the verifier made.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSimulatorStore } from '../../store/useSimulatorStore';
import { useVerificationStore } from '../../store/useVerificationStore';
import { circuitSignature, summariseFaults } from '../../utils/faultsSummary';
import './FaultsPanel.css';

const AGE_TICK_MS = 5000;

function ageLabel(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.round(m / 60)} h`;
}

export const FaultsPanel: React.FC = () => {
  const { t } = useTranslation();
  const result = useVerificationStore((s) => s.result);
  const checkedAt = useVerificationStore((s) => s.signature === undefined ? null : s.checkedAt);
  const verifiedSignature = useVerificationStore((s) => s.signature);
  const components = useSimulatorStore((s) => s.components);
  const wires = useSimulatorStore((s) => s.wires);
  const [, setTick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setTick((v) => v + 1), AGE_TICK_MS);
    return () => clearInterval(id);
  }, []);

  const currentSignature = useMemo(() => circuitSignature(components, wires), [components, wires]);
  const stale = !!verifiedSignature && verifiedSignature !== currentSignature;
  const summary = useMemo(() => summariseFaults(result), [result]);

  if (!result) {
    return (
      <div className="faults-panel faults-panel-empty">
        {t('editor.faults.noRun', 'No check yet. Press Run and the circuit is verified first.')}
      </div>
    );
  }

  const age = checkedAt ? ageLabel(Date.now() - checkedAt) : '';

  return (
    <div className="faults-panel">
      <div className="faults-header">
        <span className="faults-title">{t('editor.faults.title', 'Faults')}</span>
        <span className="faults-count faults-count-error">
          {t('editor.faults.errors', '{{count}} error', { count: summary.errors.length })}
        </span>
        <span className="faults-count faults-count-warning">
          {t('editor.faults.warnings', '{{count}} warning', { count: summary.warnings.length })}
        </span>
        <span className="faults-age">
          {t('editor.faults.checkedAgo', 'checked {{age}} ago', { age })}
        </span>
      </div>
      {stale && (
        <div className="faults-stale">
          {t(
            'editor.faults.stale',
            'The circuit changed since that run. These findings describe the circuit as it was; press Run to check it again.',
          )}
        </div>
      )}
      <div className={`faults-list${stale ? ' faults-list-stale' : ''}`}>
        {summary.total === 0 && (
          <div className="faults-clean">
            {t('editor.faults.clean', 'No faults found in {{count}} components.', {
              count: result.componentsChecked,
            })}
          </div>
        )}
        {[...summary.errors, ...summary.warnings].map((f, i) => (
          <div key={`${f.code}-${i}`} className={`faults-row faults-row-${f.severity}`}>
            <span className={`faults-sev faults-sev-${f.severity}`}>
              {f.severity === 'error'
                ? t('editor.faults.error', 'Error')
                : t('editor.faults.warning', 'Warning')}
            </span>
            <span className="faults-code">{f.code}</span>
            <span className="faults-message">{f.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
};
