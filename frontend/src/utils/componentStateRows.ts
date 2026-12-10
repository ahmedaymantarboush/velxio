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
 * The unit a property carries, taken from the inspector's own metadata: the
 * parenthetical in the property's label ("Coil voltage (V)"), or the first one
 * in its description when the label has none. Nothing is inferred from the key
 * name and no unit is invented: a property whose metadata states no unit gets
 * `null` and the table shows it bare.
 */
export function unitFromPropertyMeta(
  meta: { properties?: ReadonlyArray<{ name: string; label?: string; description?: string }> } | undefined,
  key: string,
): string | null {
  const prop = meta?.properties?.find((p) => p.name === key);
  if (!prop) return null;
  for (const text of [prop.label, prop.description]) {
    if (typeof text !== 'string') continue;
    const match = /\(([^()]{1,12})\)\s*$/.exec(text) ?? /\(([^()]{1,12})\)/.exec(text);
    if (match) {
      const unit = match[1].trim();
      // A parenthetical that is a sentence fragment, not a unit, is not a unit.
      if (unit && !/\s{2,}|[.;:]/.test(unit)) return unit;
    }
  }
  return null;
}

export function componentStateRows(
  components: ReadonlyArray<{ id: string; type?: unknown; properties?: Record<string, unknown> }>,
  unitFor?: (type: string, key: string) => string | null,
): ComponentStateRow[] {
  return components
    .map((c) => {
      const props = c.properties ?? {};
      let state: ComponentStateField | null = null;
      for (const key of LIVE_KEYS) {
        const text = asText(props[key]);
        // An empty string is a property with nothing in it, not a live zero.
        if (text !== '') {
          state = { key, value: text };
          break;
        }
      }
      const fields = Object.keys(props)
        .filter((k) => !HIDDEN.has(k) && k !== state?.key && k !== 'label')
        .sort()
        .map((k) => {
          const unit = unitFor?.(String(c.type ?? ''), k) ?? undefined;
          return { key: k, value: asText(props[k]), ...(unit ? { unit } : {}) };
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
