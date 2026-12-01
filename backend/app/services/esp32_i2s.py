"""ESP32-S3 I2S host bridge (project i2s-2026-12).

The QEMU side (hw/misc/esp32s3_i2s.c, std/Philips mode, GDMA-backed) calls two
host callbacks appended to the picsimlab callback struct, AFTER
picsimlab_spi_event_batch (field order is ABI):

    void (*picsimlab_i2s_tx_event)(uint8_t port, uint8_t bits, uint8_t channels,
                                   uint32_t rate, const int32_t *data, int nframes);
    int  (*picsimlab_i2s_rx_pull)(uint8_t port, uint8_t bits, uint8_t channels,
                                  uint32_t rate, int32_t *out, int nframes);

`data` / `out` are interleaved signed int32 samples LEFT-JUSTIFIED at `bits`
(i.e. a 24-bit sample is a plain signed value in -2^23..2^23-1), one frame =
`channels` int32. rx_pull returns the number of frames it wrote; QEMU fills
the rest with the line's idle level (a floating SD line reads 0). Both run on
the QEMU iothread: nothing here blocks, and events go through the worker's
bounded emit queue.

The worker turns TX blocks into `i2s_frame` events carrying the GPIOs the
BCLK / WS / SD signals are routed to (read off the GPIO matrix), and answers
`i2s_rx_request` with whatever the frontend pushed in an `i2s_rx` command.
"""

from __future__ import annotations

import base64
import collections
import ctypes
import threading
from typing import Callable

# ESP32-S3 GPIO-matrix signal ids (ESP-IDF v5.3 components/soc/esp32s3/include/
# soc/gpio_sig_map.h). Output signals drive a pad; the RX clock signals are
# outputs too when the S3 is the master.
#   port: {role: signal}
S3_I2S_SIGNALS = {
    0: {'tx_bclk': 22, 'tx_ws': 24, 'tx_sd': 25, 'rx_bclk': 26, 'rx_ws': 27, 'mclk': 23},
    1: {'tx_bclk': 28, 'tx_ws': 29, 'tx_sd': 30, 'rx_bclk': 31, 'rx_ws': 32, 'mclk': 21},
}

I2S_TX_EVENT = ctypes.CFUNCTYPE(
    None, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint32,
    ctypes.POINTER(ctypes.c_int32), ctypes.c_int)
I2S_RX_PULL = ctypes.CFUNCTYPE(
    ctypes.c_int, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint32,
    ctypes.POINTER(ctypes.c_int32), ctypes.c_int)

# A ring holds at most this many seconds of pushed RX audio; older is dropped.
# The host answers an RX request after a WS -> browser -> WS round trip that can
# take 100s of ms; a ring that small ran dry and the guest read zeros (35-50% of
# blocks). Ask early (0.6 s low water), ask for 1.2 s, keep up to 2 s.
_RING_SECONDS = 2.0
# Ask the frontend for more when the ring holds less than this much.
_LOW_WATER_SECONDS = 0.6


def pad_for_signal(out_sel, signal: int, count: int) -> int | None:
    """GPIO whose gpio_out_sel selects `signal`, or None. `out_sel` is the matrix table."""
    for gpio in range(count):
        if (int(out_sel[gpio]) & 0xFF) == signal:
            return gpio
    return None


class I2sHost:
    """Callback pair + RX rings for the S3's two I2S ports."""

    def __init__(self, emit: Callable[[dict], None],
                 read_out_sel: Callable[[], tuple | None], gpio_count: int = 49) -> None:
        self._emit = emit
        self._read_out_sel = read_out_sel
        self._gpio_count = gpio_count
        self._lock = threading.Lock()
        # (port) -> deque of interleaved int32 frames, as a flat list per channel count
        self._rx: dict[int, collections.deque] = {}
        self._rx_channels: dict[int, int] = {}
        self._asked: dict[int, bool] = {}
        self.tx_cb = I2S_TX_EVENT(self._on_tx)
        self.rx_cb = I2S_RX_PULL(self._on_rx)

    # ── pins ────────────────────────────────────────────────────────────────
    def pins(self, port: int, direction: str) -> dict:
        """GPIOs carrying BCLK / WS / SD for a port, read off the matrix now.

        RX falls back to the TX clock signals: a full-duplex peripheral shares
        the clock pads, and IDF's i2s_std in duplex mode routes only the TX
        ones.
        """
        sig = S3_I2S_SIGNALS.get(port)
        table = self._read_out_sel() if sig else None
        if not sig or table is None:
            return {'bclk': None, 'ws': None, 'data': None}
        d = 'tx' if direction == 'tx' else 'rx'
        bclk = pad_for_signal(table, sig[d + '_bclk'], self._gpio_count)
        ws = pad_for_signal(table, sig[d + '_ws'], self._gpio_count)
        if d == 'rx':
            if bclk is None:
                bclk = pad_for_signal(table, sig['tx_bclk'], self._gpio_count)
            if ws is None:
                ws = pad_for_signal(table, sig['tx_ws'], self._gpio_count)
        data = pad_for_signal(table, sig['tx_sd'], self._gpio_count) if d == 'tx' else None
        return {'bclk': bclk, 'ws': ws, 'data': data}

    # ── guest TX ────────────────────────────────────────────────────────────
    def _on_tx(self, port, bits, channels, rate, data, nframes) -> None:
        try:
            n = int(nframes) * int(channels)
            if n <= 0:
                return
            raw = ctypes.string_at(data, n * 4)
            pins = self.pins(int(port), 'tx')
            self._emit({'type': 'i2s_frame', 'port': int(port), 'rate': int(rate),
                        'bits': int(bits), 'channels': int(channels),
                        'bclk': pins['bclk'], 'ws': pins['ws'], 'data': pins['data'],
                        'pcm': base64.b64encode(raw).decode('ascii')})
        except Exception:  # noqa: BLE001 - an iothread callback never raises
            pass

    # ── guest RX ────────────────────────────────────────────────────────────
    def _on_rx(self, port, bits, channels, rate, out, nframes) -> int:
        try:
            port, channels, rate, nframes = int(port), int(channels), int(rate), int(nframes)
            want = nframes * channels
            with self._lock:
                ring = self._rx.get(port)
                have = len(ring) if ring is not None else 0
                take = min(have, want)
                take -= take % channels
                for i in range(take):
                    out[i] = ring.popleft()
                left = have - take
                low = int(rate * channels * _LOW_WATER_SECONDS)
                ask = left < max(low, want) and not self._asked.get(port)
                if ask:
                    self._asked[port] = True
            if ask:
                pins = self.pins(port, 'rx')
                self._emit({'type': 'i2s_rx_request', 'port': port, 'rate': rate,
                            'bits': int(bits), 'channels': channels,
                            'bclk': pins['bclk'], 'ws': pins['ws'],
                            'frames': max(nframes * 4, int(rate * _LOW_WATER_SECONDS * 2))})
            return take // channels
        except Exception:  # noqa: BLE001
            return 0

    def push_rx(self, port: int, rate: int, channels: int, pcm_b64: str) -> int:
        """Frontend `i2s_rx` command: interleaved int32 LE samples for `port`."""
        try:
            raw = base64.b64decode(pcm_b64)
        except Exception:  # noqa: BLE001
            return 0
        n = len(raw) // 4
        vals = (ctypes.c_int32 * n).from_buffer_copy(raw[: n * 4])
        cap = int(max(rate, 8000) * channels * _RING_SECONDS)
        with self._lock:
            ring = self._rx.setdefault(port, collections.deque())
            ring.extend(vals)
            while len(ring) > cap:
                ring.popleft()
            self._rx_channels[port] = channels
            self._asked[port] = False
        return n // max(channels, 1)
