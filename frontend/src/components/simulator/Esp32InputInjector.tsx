/**
 * Dock popover for the analog and touch inputs of an ESP32 / ESP32-S3 board.
 *
 * A sketch that calls analogRead() or reads a touch pad has nothing driving
 * those pads in the browser unless a part is wired to them. These controls set
 * them by hand: an ADC pin takes a voltage in millivolts (0-3300), a touch pad
 * takes the raw counter the touch peripheral reports. Values go to the board's
 * worker over the same socket as every other input (`esp32_adc_set`,
 * `esp32_touch_set`), so the guest reads exactly what was set.
 *
 * Touch counters follow the silicon: on the ESP32-S3 a touched pad reads HIGHER
 * than idle (idle model value 20000), on the classic ESP32 it reads LOWER
 * (idle ~1500). "Release" returns a pad to its idle reading.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getEsp32Bridge, useSimulatorStore } from '../../store/useSimulatorStore';
import { toQemuBoardType } from '../../simulation/Esp32Bridge';
import type { BoardKind } from '../../types/board';
import { usePopoverInView } from './popoverPlacement';

interface Props {
  boardId: string;
  boardKind: BoardKind;
}

interface InputBridge {
  setAdc?: (channel: number, millivolts: number) => void;
  setTouch?: (pad: number, raw: number) => void;
  releaseTouch?: (pad: number) => void;
  adcChannelForGpio?: (gpio: number) => number;
}

export interface AdcPin {
  gpio: number;
  channel: number;
  label: string;
}
export interface TouchPad {
  pad: number;
  gpio: number;
  label: string;
}

const CLASSIC_ADC2 = [4, 0, 2, 15, 13, 12, 14, 27, 25, 26];
const CLASSIC_ADC1 = [36, 37, 38, 39, 32, 33, 34, 35];
const CLASSIC_TOUCH_GPIO = [4, 0, 2, 15, 13, 12, 14, 27, 33, 32]; // T0..T9

/** ADC pins of the chip with the channel index the worker takes
 *  (ADC1 channel c = c, second unit = 10 + c, the tab's own convention). */
export function adcPinsFor(chip: 'esp32' | 'esp32-s3'): AdcPin[] {
  if (chip === 'esp32-s3') {
    const out: AdcPin[] = [];
    for (let g = 1; g <= 10; g++) out.push({ gpio: g, channel: g - 1, label: `GPIO${g} (ADC1_CH${g - 1})` });
    for (let g = 11; g <= 20; g++) out.push({ gpio: g, channel: 10 + (g - 11), label: `GPIO${g} (ADC2_CH${g - 11})` });
    return out;
  }
  const out: AdcPin[] = CLASSIC_ADC1.map((g, i) => ({ gpio: g, channel: i, label: `GPIO${g} (ADC1_CH${i})` }));
  CLASSIC_ADC2.forEach((g, i) => out.push({ gpio: g, channel: 10 + i, label: `GPIO${g} (ADC2_CH${i})` }));
  return out;
}

export function touchPadsFor(chip: 'esp32' | 'esp32-s3'): TouchPad[] {
  if (chip === 'esp32-s3') {
    return Array.from({ length: 14 }, (_, i) => ({ pad: i + 1, gpio: i + 1, label: `T${i + 1} (GPIO${i + 1})` }));
  }
  return CLASSIC_TOUCH_GPIO.map((g, i) => ({ pad: i, gpio: g, label: `T${i} (GPIO${g})` }));
}

export function supportsInputInjection(kind: BoardKind): boolean {
  try {
    const chip = toQemuBoardType(kind);
    return chip === 'esp32' || chip === 'esp32-s3';
  } catch {
    return false;
  }
}

const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 };
const num: React.CSSProperties = {
  width: 62,
  background: 'var(--wb-3)',
  color: 'var(--wb-12)',
  border: '1px solid var(--wb-6)',
  borderRadius: 3,
  fontSize: 11,
  padding: '1px 3px',
};
const smallBtn: React.CSSProperties = {
  background: 'none',
  border: '1px solid var(--wb-6)',
  borderRadius: 3,
  color: 'var(--wb-12)',
  fontSize: 10,
  padding: '0 5px',
  cursor: 'pointer',
};

export const Esp32InputInjector: React.FC<Props> = ({ boardId, boardKind }) => {
  const chip = toQemuBoardType(boardKind) === 'esp32-s3' ? 'esp32-s3' : 'esp32';
  const adcPins = adcPinsFor(chip);
  const touchPads = touchPadsFor(chip);
  const touchMax = chip === 'esp32-s3' ? 100000 : 65535;
  const touchIdleHint = chip === 'esp32-s3' ? 20000 : 1500;
  const touchMin = chip === 'esp32-s3' ? 0 : 1; // classic: raw 0 means idle in QEMU
  const touchStart = chip === 'esp32-s3' ? 40000 : 500;

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'adc' | 'touch'>('adc');
  const [adc, setAdcState] = useState<Record<number, number>>({});
  const [touch, setTouchState] = useState<Record<number, number>>({});
  const rootRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const place = usePopoverInView(open, rootRef, popoverRef, boardId);
  const running = useSimulatorStore((s) => s.boards.find((b) => b.id === boardId)?.running ?? false);

  // A run starts from the guest's defaults, so what the panel shows is cleared
  // when the simulation stops: panel and guest never disagree.
  useEffect(() => {
    if (!running) {
      setAdcState({});
      setTouchState({});
    }
  }, [running]);

  const bridge = useCallback(
    () => getEsp32Bridge(boardId) as unknown as InputBridge | undefined,
    [boardId],
  );

  const sendAdc = (p: AdcPin, mv: number) => {
    const v = Math.max(0, Math.min(3300, Number.isFinite(mv) ? mv : 0));
    setAdcState((s) => ({ ...s, [p.gpio]: v }));
    bridge()?.setAdc?.(p.channel, v);
  };
  const sendTouch = (t: TouchPad, raw: number) => {
    const v = Math.max(touchMin, Math.min(touchMax, Math.round(Number.isFinite(raw) ? raw : 0)));
    setTouchState((s) => ({ ...s, [t.pad]: v }));
    bridge()?.setTouch?.(t.pad, v);
  };
  const release = (t: TouchPad) => {
    setTouchState((s) => {
      const n = { ...s };
      delete n[t.pad];
      return n;
    });
    bridge()?.releaseTouch?.(t.pad);
  };

  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      <button
        data-testid="esp32-inputs-toggle"
        onClick={() => setOpen((v) => !v)}
        title="Set ADC voltages and touch pad values (simulation inputs)"
        style={{
          backgroundColor: open ? 'rgba(88,166,255,0.15)' : 'transparent',
          border: `1px solid ${open ? '#58a6ff' : 'transparent'}`,
          borderRadius: 4,
          padding: '4px 10px',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          color: open ? '#58a6ff' : 'var(--wb-12)',
          fontSize: 13,
          cursor: 'pointer',
        }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 12h4l3-8 4 16 3-8h4" />
        </svg>
        <span>Inputs</span>
      </button>

      {open && (
        <div
          ref={popoverRef}
          data-testid="esp32-inputs-popover"
          style={{
            ...place,
            zIndex: 40,
            background: 'var(--wb-5)',
            border: '1px solid var(--wb-6)',
            borderRadius: 6,
            padding: 10,
            width: 300,
            maxHeight: 360,
            overflowY: 'auto',
            boxShadow: 'var(--shadow-3)',
            color: 'var(--wb-12)',
            fontSize: 12,
          }}
        >
          <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
            {(['adc', 'touch'] as const).map((k) => (
              <button
                key={k}
                data-testid={`esp32-inputs-tab-${k}`}
                onClick={() => setTab(k)}
                style={{
                  ...smallBtn,
                  fontSize: 12,
                  padding: '2px 8px',
                  borderColor: tab === k ? '#58a6ff' : 'var(--wb-6)',
                  color: tab === k ? '#58a6ff' : 'var(--wb-12)',
                }}
              >
                {k === 'adc' ? 'ADC (mV)' : 'Touch'}
              </button>
            ))}
          </div>
          {!running && (
            <div style={{ marginBottom: 6, opacity: 0.7 }}>Start the simulation to apply values.</div>
          )}

          {tab === 'adc' &&
            adcPins.map((p) => {
              const v = adc[p.gpio] ?? 0;
              return (
                <div key={p.gpio} style={row} data-testid={`adc-row-${p.gpio}`}>
                  <span style={{ width: 118, fontSize: 11 }}>{p.label}</span>
                  <input
                    type="range"
                    min={0}
                    max={3300}
                    step={1}
                    value={v}
                    data-testid={`adc-slider-${p.gpio}`}
                    onChange={(e) => sendAdc(p, Number(e.target.value))}
                    style={{ flex: 1, minWidth: 0 }}
                  />
                  <input
                    type="number"
                    min={0}
                    max={3300}
                    value={v}
                    data-testid={`adc-input-${p.gpio}`}
                    onChange={(e) => sendAdc(p, Number(e.target.value))}
                    style={num}
                  />
                </div>
              );
            })}

          {tab === 'touch' && (
            <>
              <div style={{ marginBottom: 6, opacity: 0.7 }}>
                Raw counter. Idle ~{touchIdleHint}
                {chip === 'esp32-s3' ? '; touched reads higher.' : '; touched reads lower. Min 1 (0 means idle).'}
              </div>
              {touchPads.map((t) => {
                const v = touch[t.pad];
                const injected = v !== undefined;
                return (
                  <div key={t.pad} style={row} data-testid={`touch-row-${t.pad}`}>
                    <span style={{ width: 88, fontSize: 11 }}>{t.label}</span>
                    <input
                      type="range"
                      min={touchMin}
                      max={touchMax}
                      step={100}
                      value={v ?? touchIdleHint}
                      data-testid={`touch-slider-${t.pad}`}
                      onChange={(e) => sendTouch(t, Number(e.target.value))}
                      style={{ flex: 1, minWidth: 0, opacity: injected ? 1 : 0.5 }}
                    />
                    <input
                      type="number"
                      min={touchMin}
                      max={touchMax}
                      value={v ?? ''}
                      placeholder="idle"
                      data-testid={`touch-input-${t.pad}`}
                      onChange={(e) => e.target.value !== '' && sendTouch(t, Number(e.target.value))}
                      style={num}
                    />
                    <button
                      style={smallBtn}
                      data-testid={`touch-press-${t.pad}`}
                      title="Touch this pad"
                      onClick={() => sendTouch(t, touchStart)}
                    >
                      touch
                    </button>
                    <button
                      style={smallBtn}
                      data-testid={`touch-release-${t.pad}`}
                      title="Back to idle"
                      disabled={!injected}
                      onClick={() => release(t)}
                    >
                      release
                    </button>
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}
    </div>
  );
};
