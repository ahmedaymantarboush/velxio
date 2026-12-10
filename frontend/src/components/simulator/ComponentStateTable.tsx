/**
 * Component state table: one row per part on the canvas, with the live value
 * the simulation writes and the rest of the part's properties.
 *
 * The row question this panel had to answer before it was built: what does a
 * row say for a part that has no live value, and is that different from a part
 * whose value is zero. It is. A part nothing drives gets a dash and the legend
 * says what the dash means; a driven part shows its value, `0` included. The
 * two are read from the part's properties every render, so neither can outlive
 * the part: delete the part and the row is gone, stop the simulation and the
 * last value the echo wrote stays what it is, a value, not a claim that the
 * engine is still driving it.
 */
import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSimulatorStore } from '../../store/useSimulatorStore';
import { useComponentStateStore } from '../../store/useComponentStateStore';
import { componentStateRows, unitFromPropertyMeta } from '../../utils/componentStateRows';
import { ComponentRegistry } from '../../services/ComponentRegistry';
import './ComponentStateTable.css';

export const ComponentStateTable: React.FC = () => {
  const { t } = useTranslation();
  const components = useSimulatorStore((s) => s.components);
  const filter = useComponentStateStore((s) => s.filter);
  const setFilter = useComponentStateStore((s) => s.setFilter);

  // Units come from the same property metadata the inspector renders, never
  // from a second table of our own: a property whose metadata states no unit
  // is shown bare rather than with one invented here.
  const rows = useMemo(() => {
    const registry = ComponentRegistry.getInstance();
    return componentStateRows(components, (type, key) =>
      unitFromPropertyMeta(registry.getById(type) as any, key),
    );
  }, [components]);
  const needle = filter.trim().toLowerCase();
  const shown = needle
    ? rows.filter((r) => {
        const hay = [r.label, r.type, r.state?.value ?? '', ...r.fields.map((f) => `${f.key}=${f.value}`)]
          .join(' ')
          .toLowerCase();
        return hay.includes(needle);
      })
    : rows;

  const liveCount = rows.filter((r) => r.state !== null).length;

  return (
    <div className="cst-panel">
      <div className="cst-header">
        <span className="cst-title">{t('editor.componentState.title', 'Component state')}</span>
        <span className="cst-count">
          {t('editor.componentState.counts', '{{total}} parts, {{live}} with a live value', {
            total: rows.length,
            live: liveCount,
          })}
        </span>
        <input
          className="cst-filter"
          type="search"
          value={filter}
          placeholder={t('editor.componentState.filter', 'Filter parts')}
          onChange={(e) => setFilter(e.target.value)}
          aria-label={t('editor.componentState.filter', 'Filter parts')}
        />
      </div>

      {rows.length === 0 ? (
        <div className="cst-empty">
          {t('editor.componentState.empty', 'No parts on the canvas yet.')}
        </div>
      ) : (
        <div className="cst-scroll">
          <table className="cst-table">
            <thead>
              <tr>
                <th>{t('editor.componentState.part', 'Part')}</th>
                <th>{t('editor.componentState.type', 'Type')}</th>
                <th className="cst-state-col">{t('editor.componentState.state', 'Live value')}</th>
                <th>{t('editor.componentState.properties', 'Properties')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <tr key={row.id} data-testid={`cst-row-${row.id}`} data-live={row.state ? 'yes' : 'no'}>
                  <td className="cst-label">{row.label}</td>
                  <td className="cst-type">{row.type}</td>
                  <td className="cst-state-col">
                    {row.state ? (
                      <span className="cst-value" data-state-key={row.state.key}>
                        {row.state.value}
                      </span>
                    ) : (
                      <span
                        className="cst-none"
                        title={t(
                          'editor.componentState.noLiveHint',
                          'The simulation writes no value to this part; what it holds is in Properties.',
                        )}
                      >
                        —
                      </span>
                    )}
                  </td>
                  <td className="cst-props">
                    {row.fields.length === 0 ? (
                      <span className="cst-none">—</span>
                    ) : (
                      row.fields.map((f) => (
                        <span className="cst-prop" key={f.key}>
                          <span className="cst-prop-key">{f.key}</span>
                          <span className="cst-prop-value">
                            {f.value}
                            {f.unit ? <span className="cst-prop-unit"> {f.unit}</span> : null}
                          </span>
                        </span>
                      ))
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="cst-legend">
        {t(
          'editor.componentState.legend',
          'A dash means the part has no live value: nothing in the simulation writes to it. 0 is a live value of zero.',
        )}
      </div>
    </div>
  );
};
