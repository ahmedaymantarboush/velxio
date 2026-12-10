/**
 * Serial Plotter panel.
 *
 * Draws the numbers a board prints to its serial port as curves: one series
 * per number in a line, last 600 samples, auto-scaled Y. Pause freezes the
 * display without stopping the simulation; Clear empties the buffer.
 *
 * The panel reads the same text the serial monitor renders
 * (`serialMonitorText`) and consumes only what is new since the last flush, so
 * a chatty sketch costs a slice of the new bytes per frame rather than a pass
 * over the whole log. Our own diagnostics lines are dropped by the parser
 * (utils/serialPlot.ts), so `[velxio]` notes never plot as spikes.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useResolvedTheme } from '../../hooks/useTheme';
import { useSimulatorStore } from '../../store/useSimulatorStore';
import { serialMonitorText } from '../../store/serialMonitorText';
import { usePlotterStore } from '../../store/usePlotterStore';
import { PlotBuffer, parsePlotValues } from '../../utils/serialPlot';
import './Plotter.css';

const COLORS = ['#38bdf8', '#f472b6', '#4ade80', '#fbbf24'];
/** Redraw at most this often; the serial batcher flushes up to 60 times a second. */
const REDRAW_MS = 100;
const PAD_LEFT = 46;
const PAD_RIGHT = 10;
const PAD_TOP = 10;
const PAD_BOTTOM = 20;

function drawPlot(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  buffer: PlotBuffer,
  theme: 'light' | 'dark',
) {
  const muted = theme === 'light' ? '#64748b' : '#94a3b8';
  const grid = theme === 'light' ? 'rgba(15,23,42,0.10)' : 'rgba(148,163,184,0.18)';
  ctx.clearRect(0, 0, width, height);
  const plotW = Math.max(1, width - PAD_LEFT - PAD_RIGHT);
  const plotH = Math.max(1, height - PAD_TOP - PAD_BOTTOM);

  let min = Infinity;
  let max = -Infinity;
  for (let s = 0; s < buffer.seriesCount; s++) {
    for (const v of buffer.series(s)) {
      if (!Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    min = 0;
    max = 1;
  }
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const span = max - min;
  const yOf = (v: number) => PAD_TOP + plotH - ((v - min) / span) * plotH;

  // Grid + Y labels.
  ctx.strokeStyle = grid;
  ctx.lineWidth = 1;
  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = muted;
  const ROWS = 4;
  for (let i = 0; i <= ROWS; i++) {
    const y = PAD_TOP + (plotH * i) / ROWS;
    ctx.beginPath();
    ctx.moveTo(PAD_LEFT, y);
    ctx.lineTo(PAD_LEFT + plotW, y);
    ctx.stroke();
    const value = max - (span * i) / ROWS;
    const label = Math.abs(value) >= 1000 ? value.toFixed(0) : value.toFixed(2);
    ctx.fillText(label, 4, y + 3);
  }
  const COLS = 6;
  for (let i = 0; i <= COLS; i++) {
    const x = PAD_LEFT + (plotW * i) / COLS;
    ctx.beginPath();
    ctx.moveTo(x, PAD_TOP);
    ctx.lineTo(x, PAD_TOP + plotH);
    ctx.stroke();
  }

  // Series. Every series shares the newest sample on the right edge.
  for (let s = 0; s < buffer.seriesCount; s++) {
    const points = buffer.series(s);
    if (points.length === 0) continue;
    ctx.strokeStyle = COLORS[s % COLORS.length];
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let started = false;
    // A strip chart: the newest sample sits on the right edge and the trace
    // slides left, so a half-filled buffer draws on the right rather than
    // leaving the live end of the curve stranded in the middle.
    const offset = buffer.capacity - points.length;
    for (let i = 0; i < points.length; i++) {
      const v = points[i];
      if (!Number.isFinite(v)) {
        started = false;
        continue;
      }
      const x = PAD_LEFT + (plotW * (i + offset)) / Math.max(1, buffer.capacity - 1);
      const y = yOf(v);
      if (started) ctx.lineTo(x, y);
      else {
        ctx.moveTo(x, y);
        started = true;
      }
    }
    ctx.stroke();
  }
}

export const Plotter: React.FC = () => {
  const { t } = useTranslation();
  const theme = useResolvedTheme();
  const activeBoard = useSimulatorStore((s) => s.boards.find((b) => b.id === s.activeBoardId));
  const paused = usePlotterStore((s) => s.paused);
  const clearEpoch = usePlotterStore((s) => s.clearEpoch);
  const togglePaused = usePlotterStore((s) => s.togglePaused);
  const clear = usePlotterStore((s) => s.clear);

  const bufferRef = useRef<PlotBuffer>(new PlotBuffer());
  const pendingLineRef = useRef('');
  const consumedRef = useRef(0);
  const lastRedrawRef = useRef(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [version, setVersion] = useState(0);

  const text = activeBoard ? serialMonitorText(activeBoard) : '';

  // Clear from the toolbar.
  useEffect(() => {
    bufferRef.current.clear();
    pendingLineRef.current = '';
    consumedRef.current = 0;
    setVersion((v) => v + 1);
  }, [clearEpoch]);

  // Consume new serial text. While paused nothing is consumed, so Run picks up
  // where it left off instead of silently dropping what scrolled past.
  useEffect(() => {
    if (paused) return;
    if (text.length < consumedRef.current) {
      // The log was cleared or the board restarted.
      bufferRef.current.clear();
      pendingLineRef.current = '';
      consumedRef.current = 0;
    }
    if (text.length === consumedRef.current) return;
    const chunk = text.slice(consumedRef.current);
    consumedRef.current = text.length;
    const lines = (pendingLineRef.current + chunk).split(/\r?\n/);
    pendingLineRef.current = lines.pop() ?? '';
    let pushed = false;
    for (const line of lines) {
      const values = parsePlotValues(line);
      if (values.length > 0) {
        bufferRef.current.push(values);
        pushed = true;
      }
    }
    if (!pushed) return;
    const now = performance.now();
    if (now - lastRedrawRef.current < REDRAW_MS) return;
    lastRedrawRef.current = now;
    setVersion((v) => v + 1);
  }, [text, paused]);

  const lastValues = useMemo(() => bufferRef.current.lastValues(), [version]);
  const seriesCount = bufferRef.current.seriesCount;
  const hasData = bufferRef.current.size > 0;

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const dpr = window.devicePixelRatio || 1;
    const width = wrap.clientWidth;
    const height = wrap.clientHeight;
    if (width === 0 || height === 0) return;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawPlot(ctx, width, height, bufferRef.current, theme);
  }, [theme]);

  useEffect(() => {
    const frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [draw, version]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => draw());
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [draw]);

  return (
    <div className="plotter-panel">
      <div className="plotter-toolbar">
        <span className="plotter-title">{t('editor.plotter.title', 'Serial Plotter')}</span>
        <button className="plotter-btn" onClick={togglePaused}>
          {paused ? t('editor.plotter.run', 'Run') : t('editor.plotter.pause', 'Pause')}
        </button>
        <button className="plotter-btn" onClick={clear}>
          {t('editor.plotter.clear', 'Clear')}
        </button>
        <span className="plotter-legend">
          {Array.from({ length: seriesCount }, (_, i) => {
            const v = lastValues[i];
            return (
              <span key={i} className="plotter-legend-item">
                <span className="plotter-swatch" style={{ background: COLORS[i % COLORS.length] }} />
                {`CH${i + 1} ${Number.isFinite(v) ? v : '—'}`}
              </span>
            );
          })}
          {bufferRef.current.hiddenSeries > 0 && (
            <span className="plotter-legend-item plotter-muted">
              {t('editor.plotter.hidden', '{{count}} more not drawn', {
                count: bufferRef.current.hiddenSeries,
              })}
            </span>
          )}
        </span>
      </div>
      <div className="plotter-canvas-wrap" ref={wrapRef}>
        <canvas ref={canvasRef} />
        {!hasData && (
          <div className="plotter-empty">
            {t(
              'editor.plotter.empty',
              'Print numbers to Serial (for example Serial.println(analogRead(A0))) and they plot here.',
            )}
          </div>
        )}
      </div>
    </div>
  );
};
