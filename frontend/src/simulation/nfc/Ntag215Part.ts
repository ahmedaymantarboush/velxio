/**
 * Ntag215Part — the NTAG215 sticker on the canvas.
 *
 * It has no pins and connects to nothing: it sits in the room, on the NFC air
 * (`nfcAir.ts`), and a PN532 that turns its field on and walks the ISO/IEC
 * 14443-3A select finds it. The silicon is `Ntag215.ts`; this file only builds
 * a tag from the element's properties, puts it on the air and reports changes
 * back to the element.
 *
 * The tab owns the tag's memory (docs/nfc-air-spec.md section 8). A PN532 that
 * runs in a QEMU worker holds a copy of it; when the guest writes a page the
 * worker sends `nfc_tag_write` and `applyNfcTagWrite` lands it here, so the
 * next exchange on either side sees the same bytes.
 */

import { PartSimulationRegistry } from '../parts/PartSimulationRegistry';
import { listenNfc, nfcAirStats } from './nfcAir';
import { DEFAULT_UID, Ntag215, NTAG215_PAGES } from './Ntag215';
import { encodeMessage, textRecord, uriRecord, wrapTlv, recordText } from './ndef';
import { uidBytes } from './iso14443a';

/** The element properties that describe the tag. All strings or booleans. */
export interface Ntag215Props {
  uid?: string;
  channel?: string;
  /** 'none' | 'text' | 'uri' */
  ndefType?: string;
  ndefText?: string;
  /** Empty = no password. Otherwise 8 hex characters. */
  password?: string;
  /** 4 hex characters. */
  pack?: string;
  /** 'write' (default) or 'readwrite': what the password protects. */
  protect?: string;
  /** Lock the whole tag read-only. */
  locked?: boolean | string;
}

const HEX = (s: string, n: number): boolean => new RegExp(`^[0-9a-fA-F]{${n}}$`).test(s.trim());

/** Build a tag from element properties. Bad values fall back and are reported. */
export function buildNtag215(props: Ntag215Props, warn: (m: string) => void = () => {}): Ntag215 {
  let uid = (props.uid ?? '').trim().replace(/[\s:]/g, '');
  if (!uid) uid = DEFAULT_UID;
  if (!HEX(uid, 14) || uid.toUpperCase().startsWith('88')) {
    warn(
      `ntag215: uid '${props.uid}' is not 7 bytes of hex (first byte not 88); using ${DEFAULT_UID}`,
    );
    uid = DEFAULT_UID;
  }
  const tag = new Ntag215({ uid: uidBytes(uid) });

  const type = (props.ndefType ?? 'none').trim().toLowerCase();
  const text = props.ndefText ?? '';
  if (type === 'text' || type === 'uri') {
    const rec = type === 'text' ? textRecord(text) : uriRecord(text);
    const tlv = wrapTlv(encodeMessage([rec]));
    if (tlv.length > 504)
      warn('ntag215: the NDEF message is larger than the 504-byte user memory; ignored');
    else tag.loadUser(tlv);
  }

  const pw = (props.password ?? '').trim();
  if (pw) {
    if (!HEX(pw, 8)) warn(`ntag215: password '${pw}' is not 8 hex characters; no password set`);
    else {
      const pk = (props.pack ?? '0000').trim();
      const packHex = HEX(pk, 4) ? pk : '0000';
      if (!HEX(pk, 4)) warn(`ntag215: pack '${pk}' is not 4 hex characters; using 0000`);
      tag.setPassword(
        uidBytes(pw),
        uidBytes(packHex),
        4,
        (props.protect ?? '').trim().toLowerCase() === 'readwrite',
      );
    }
  }
  const lk = props.locked;
  if (
    lk === true ||
    (typeof lk === 'string' && ['true', '1', 'yes', 'on'].includes(lk.trim().toLowerCase()))
  ) {
    tag.lockAll();
  }
  return tag;
}

/** Every live tag by component id, for the worker's write-back. */
const live = new Map<string, Ntag215>();

export function ntagById(componentId: string): Ntag215 | undefined {
  return live.get(componentId);
}

/**
 * A page the worker's guest wrote (`nfc_tag_write`). The twin has already
 * applied the tag's own lock rules, so the tab takes the bytes as given.
 * Returns whether a tag with that UID was found.
 */
export function applyNfcTagWrite(msg: { uid: string; page: number; data: string }): boolean {
  const uid = msg.uid.toUpperCase();
  for (const tag of live.values()) {
    if (tag.uidHex !== uid) continue;
    if (msg.page < 0 || msg.page >= NTAG215_PAGES) return false;
    tag.loadPage(msg.page, uidBytes(msg.data));
    tag.onWrite?.(msg.page, uidBytes(msg.data));
    return true;
  }
  return false;
}

type NtagElement = HTMLElement & {
  setFieldOn?: (on: boolean) => void;
  refresh?: () => void;
  ndefReadback?: string;
  memoryHex?: string;
};

PartSimulationRegistry.register('ntag215', {
  attachEvents: (element, _simulator, _getPin, componentId) => {
    const el = element as NtagElement;
    const props = el as unknown as Ntag215Props;
    const channel = () => (typeof props.channel === 'string' ? props.channel : '');
    const tag = buildNtag215(props, (m) => console.warn(`[nfc] ${componentId}: ${m}`));
    live.set(componentId, tag);

    tag.onPower = (powered) => {
      el.setFieldOn?.(powered);
    };
    tag.onWrite = (page, data) => {
      try {
        const recs = tag.ndef();
        const first =
          recs && recs.length ? recs.map(recordText).find((t) => t !== null) : undefined;
        el.ndefReadback = first ?? '';
        el.memoryHex = Array.from(tag.mem, (b) => b.toString(16).padStart(2, '0')).join('');
        el.refresh?.();
        if (typeof CustomEvent !== 'undefined') {
          el.dispatchEvent?.(
            new CustomEvent('ntag-write', { detail: { page, data: Array.from(data) } }),
          );
        }
      } catch {
        /* the canvas is not the tag */
      }
    };

    const off = listenNfc(componentId, channel, tag.sink);
    // A sticker laid on a reader that is already running is powered at once.
    // The air announces transitions only, so ask which fields are on now. Only
    // readers with no channel can be matched here; a channelled field reaches
    // the tag at its next on/off.
    if (channel() === '') {
      for (const readerId of nfcAirStats.fieldOn) {
        tag.sink.onField?.({
          kind: 'field',
          on: true,
          sourceId: readerId,
          channel: '',
          atMs: Date.now(),
        });
      }
    }
    return () => {
      off();
      live.delete(componentId);
      tag.onPower = null;
      tag.onWrite = null;
    };
  },
});
