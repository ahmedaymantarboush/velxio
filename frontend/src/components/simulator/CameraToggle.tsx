/**
 * Camera button rendered on the canvas header for ESP32-CAM boards.
 *
 * Click → asks for webcam permission → starts streaming JPEG frames at
 * 10 fps over the existing simulator WebSocket. The frames flow into
 * the QEMU OV2640+I²S peripheral so user sketches that call
 * `esp_camera_fb_get()` see real webcam content (subject to the
 * upstream-driver caveats documented in test/test-esp32-cam/autosearch/10).
 *
 * Visual states:
 *   idle       grey camera icon
 *   requesting orange (pulsing) — browser permission prompt visible
 *   streaming  green + frame counter — frames flowing
 *   denied     red, click-to-retry
 *   error      red, hover for message
 */
import React from 'react';
import { useWebcamFrames } from '../../hooks/useWebcamFrames';
import { getEsp32Bridge, useSimulatorStore } from '../../store/useSimulatorStore';

interface CameraToggleProps {
  boardId: string | null;
  /** Per-board frame byte budget (see useWebcamFrames). Omit for the
   *  default QEMU ESP32-CAM bound. */
  maxFrameBytes?: number;
}

/** Live view of the frames the guest camera is receiving (what it records). */
export const CameraPreview: React.FC<{ url: string | null; frames: number; bytes: number; label: string }> = ({
  url, frames, bytes, label,
}) => (
  <div
    data-camera-preview
    style={{
      position: 'absolute', bottom: 'calc(100% + 6px)', left: 0, zIndex: 50,
      background: '#161b22', border: '1px solid #3fb950', borderRadius: 6, padding: 4,
      boxShadow: '0 4px 14px rgba(0,0,0,.5)', width: 328,
    }}
  >
    <div style={{ position: 'relative', width: 320, height: 240, background: '#000' }}>
      {url ? (
        <img data-camera-preview-img src={url} alt="Camera preview" width={320} height={240}
             style={{ display: 'block', width: 320, height: 240 }} />
      ) : (
        <div style={{ color: '#8b949e', font: '12px sans-serif', padding: 12 }}>Waiting for a frame…</div>
      )}
      {url && (
        <span style={{ position: 'absolute', top: 4, left: 4, color: '#fff', font: '11px sans-serif',
                       background: 'rgba(200,0,0,.8)', borderRadius: 3, padding: '1px 5px' }}>● REC</span>
      )}
    </div>
    <div style={{ color: '#c9d1d9', font: '11px sans-serif', marginTop: 3 }}>
      {label} · {frames} frames · {(bytes / 1024).toFixed(1)} KB
    </div>
  </div>
);

export const CameraToggle: React.FC<CameraToggleProps> = ({ boardId, maxFrameBytes }) => {
  const {
    status,
    errorMessage,
    framesSent,
    lastFrameBytes,
    lastQualityUsed,
    lastDownscaled,
    previewUrl,
    start,
    stop,
  } = useWebcamFrames(maxFrameBytes);

  // The webcam starts when the FIRMWARE starts its camera (esp_camera_init
  // addressing the sensor: the worker's camera_init event), never merely
  // because the simulation started or the board sits on the canvas. Only once
  // per run: stopping the stream by hand must not re-trigger it. The browser's
  // permission prompt is the user's consent; the toggle stays the manual switch.
  const running = useSimulatorStore((st) => st.running);
  // Resolved on every render (the map is not reactive; the bridge is replaced
  // when a board is rebuilt), so the effect re-subscribes to the current one.
  const bridge = boardId ? getEsp32Bridge(boardId) : undefined;
  const startedForRunRef = React.useRef(false);
  const statusRef = React.useRef(status);
  statusRef.current = status;
  React.useEffect(() => {
    if (!running) {
      startedForRunRef.current = false;
      return;
    }
    if (!bridge || !boardId) return;
    return bridge.subscribeCameraInit(() => {
      if (startedForRunRef.current || statusRef.current === 'streaming') return;
      startedForRunRef.current = true;
      void start(boardId);
    });
  }, [running, boardId, bridge, start]);

  const [showPreview, setShowPreview] = React.useState(true);

  const handleClick = () => {
    if (!boardId) return;
    if (status === 'streaming') {
      stop();
    } else {
      void start(boardId);
    }
  };

  const isOn = status === 'streaming';

  // Build a streaming tooltip that exposes the adaptive encoder state.
  // Users see "auto-tuned" hints when the encoder had to drop quality
  // or downscale — useful diagnostic for HD/4K webcams.
  const streamingTooltip = () => {
    const kb = (lastFrameBytes / 1024).toFixed(1);
    const q = lastQualityUsed.toFixed(2);
    const tuneNote = lastDownscaled
      ? ` (auto-downscaled, q=${q})`
      : lastQualityUsed < 0.3
        ? ` (auto-tuned to q=${q})`
        : ` (q=${q})`;
    return `Streaming webcam (${framesSent} frames, last=${kb} KB${tuneNote}) — click to stop`;
  };

  const tooltip =
    status === 'streaming'
      ? streamingTooltip()
      : status === 'requesting'
        ? 'Asking for camera permission…'
        : status === 'denied'
          ? `Permission denied. Click to retry.`
          : status === 'error'
            ? `Webcam error: ${errorMessage ?? 'unknown'}`
            : 'Use webcam as ESP32-CAM camera';

  const color =
    status === 'streaming'
      ? '#3fb950'
      : status === 'requesting'
        ? '#f0883e'
        : status === 'denied' || status === 'error'
          ? '#f85149'
          : '#ccc';

  return (
    <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
    {isOn && showPreview && (
      <CameraPreview url={previewUrl} frames={framesSent} bytes={lastFrameBytes} label="320×240 JPEG" />
    )}
    {isOn && (
      <button
        type="button"
        data-camera-preview-toggle
        onClick={() => setShowPreview((v) => !v)}
        title={showPreview ? 'Hide camera preview' : 'Show camera preview'}
        style={{ background: 'transparent', border: 'none', color: showPreview ? '#3fb950' : '#ccc',
                 cursor: 'pointer', padding: '0 4px', height: 24 }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" />
        </svg>
      </button>
    )}
    <button
      onClick={handleClick}
      disabled={!boardId || status === 'requesting'}
      title={tooltip}
      // Ants while the button wants a click DURING a run (idle after a
      // failed/stopped auto-start, denied, error): a camera sketch is
      // starving without frames. Never while the sim is stopped — the
      // button is not asking for anything then. Solid border once
      // streaming or asking.
      // Static layout is in .canvas-cam-mic-btn so the toolbar @container
      // query can collapse the label to icon-only (an inline font-size would
      // beat it). Only state-driven styles stay inline below.
      className={`canvas-cam-mic-btn${
        running && boardId && status !== 'streaming' && status !== 'requesting'
          ? ' velxio-btn-ants'
          : ''
      }`}
      style={{
        // backgroundColor, NOT the background shorthand: inline shorthand
        // would wipe the class's background-image and kill the ants.
        backgroundColor: isOn ? 'rgba(63,185,80,0.15)' : 'transparent',
        border: `1px solid ${
          isOn ? '#3fb950' : status === 'requesting' ? '#555' : 'transparent'
        }`,
        color,
        cursor: boardId ? 'pointer' : 'not-allowed',
        // Inline only while requesting. 'none' here would OVERRIDE the
        // .velxio-btn-ants class animation (inline beats class), which is
        // exactly how the ants shipped dead the first time.
        animation:
          status === 'requesting'
            ? 'velxio-pulse 1s ease-in-out infinite'
            : undefined,
      }}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
        <circle cx="12" cy="13" r="4" />
      </svg>
      <span>
        {isOn ? `Camera ${framesSent}` : 'Camera'}
      </span>
    </button>
    </div>
  );
};
