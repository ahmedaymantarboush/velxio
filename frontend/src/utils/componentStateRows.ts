/**
 * Rows for the component state table.
 *
 * Every row is built from the part that is on the canvas right now: its
 * properties as the project data holds them. Nothing here remembers a part or
 * a value from an earlier run, so a row cannot outlive the part it describes.
 *
 * The live column needs care. Parts the simulation drives (an LED's lit state,
 * a buzzer's level, a relay's coil) get `state` or `value` written into their
 * properties by the pin echo. Parts that draw their own state elsewhere (an
 * LCD's text, a 7-segment digit, a plain resistor) have no such key at all.
 * Those are two different facts and the table says so: `state === null` means
 * the part has no live value, while `state.value === '0'` is a live value that
 * happens to be zero. A row must never show a dash for a zero or a zero for a
 * part nothing writes to.
 */
export interface ComponentStateField {
  key: string;
  /** The name the inspector shows for this property, else the key itself. */
  label: string;
  value: string;
  /** Unit the inspector's property metadata states for this key, if any. */
  unit?: string;
}

export interface ComponentStateRow {
  id: string;
  type: string;
  label: string;
  /** The live value the simulation writes, or null when the part has none. */
  state: ComponentStateField | null;
  /** Every other property the part carries, for the detail column. */
  fields: ComponentStateField[];
}

/** Keys the simulation writes when it drives a part. */
const LIVE_KEYS = ['state', 'value'] as const;

/** Layout properties: they describe where the part sits, not what it is. */
const HIDDEN = new Set(['x', 'y', 'rotation', 'flip', 'labelPosition']);

function asText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * What the inspector's metadata says about one property: the name it shows and
 * the unit it states. Both come from the same place the inspector reads, so the
 * table and the dialog can never disagree. The unit is the parenthetical at the
 * end of the label ("Coil voltage (V)"), or the first one in the description
 * when the label has none; nothing is inferred from the key name and no unit is
 * invented, so a property whose metadata states none gets `unit: undefined` and
 * the table shows it bare.
 */
export function propertyMeta(
  meta: { properties?: ReadonlyArray<{ name: string; label?: string; description?: string }> } | undefined,
  key: string,
): { label: string; unit?: string } {
  const prop = meta?.properties?.find((p) => p.name === key);
  // The label as the inspector shows it, minus a trailing unit parenthetical:
  // the unit is printed once, after the value, not twice in one cell.
  const rawLabel = typeof prop?.label === 'string' ? prop.label.trim() : '';
  const label = rawLabel.replace(/\s*\([^()]{1,12}\)\s*$/, '').trim() || rawLabel || key;
  for (const text of [prop?.label, prop?.description]) {
    if (typeof text !== 'string') continue;
    const match = /\(([^()]{1,12})\)\s*$/.exec(text) ?? /\(([^()]{1,12})\)/.exec(text);
    if (match) {
      const unit = match[1].trim();
      // A parenthetical that is a sentence fragment, not a unit, is not a unit.
      if (unit && !/\s{2,}|[.;:]/.test(unit)) return { label, unit };
    }
  }
  return { label };
}

/** The unit alone, for callers that only need that. */
export function unitFromPropertyMeta(
  meta: { properties?: ReadonlyArray<{ name: string; label?: string; description?: string }> } | undefined,
  key: string,
): string | null {
  return propertyMeta(meta, key).unit ?? null;
}

export function componentStateRows(
  components: ReadonlyArray<{ id: string; type?: unknown; properties?: Record<string, unknown> }>,
  metaFor?: (type: string, key: string) => { label: string; unit?: string },
): ComponentStateRow[] {
  return components
    .map((c) => {
      const props = c.properties ?? {};
      let state: ComponentStateField | null = null;
      for (const key of LIVE_KEYS) {
        const text = asText(props[key]);
        // An empty string is a property with nothing in it, not a live zero.
        if (text !== '') {
          const meta = metaFor?.(String(c.type ?? ''), key);
          state = { key, label: meta?.label ?? key, value: text, ...(meta?.unit ? { unit: meta.unit } : {}) };
          break;
        }
      }
      const fields = Object.keys(props)
        .filter((k) => !HIDDEN.has(k) && k !== state?.key && k !== 'label')
        .sort()
        .map((k) => {
          const meta = metaFor?.(String(c.type ?? ''), k);
          const unit = meta?.unit;
          // The label the inspector shows, never a prettified key of our own.
          return { key: k, label: meta?.label ?? k, value: asText(props[k]), ...(unit ? { unit } : {}) };
        })
        .filter((f) => f.value !== '');
      const label = typeof props.label === 'string' && props.label ? props.label : String(c.type ?? '');
      return { id: c.id, type: String(c.type ?? ''), label, state, fields };
    })
    .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

/** True when the row has no live value: what the table shows as a dash. */
export function hasLiveValue(row: ComponentStateRow): boolean {
  return row.state !== null;
}
