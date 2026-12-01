"""I2S host bridge (backend/app/services/esp32_i2s.py): pads off the matrix, TX events, RX ring.

Runs without QEMU: the callbacks are driven through their ctypes entry points
the way libqemu-xtensa would call them.
"""
import base64
import ctypes
import struct
import sys
import pathlib

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[3] / 'backend'))
from app.services.esp32_i2s import I2sHost, S3_I2S_SIGNALS  # noqa: E402


def _table(routes: dict[int, int], n: int = 49):
    t = (ctypes.c_uint32 * n)()
    for gpio, sig in routes.items():
        t[gpio] = sig
    return t


def _host(routes):
    events = []
    host = I2sHost(events.append, lambda: _table(routes))
    return host, events


def test_tx_block_carries_pads_resolved_through_the_matrix():
    s = S3_I2S_SIGNALS[0]
    host, events = _host({4: s['tx_bclk'], 5: s['tx_ws'], 6: s['tx_sd']})
    samples = (ctypes.c_int32 * 4)(100, -100, 200, -200)  # 2 stereo frames
    host.tx_cb(0, 16, 2, 44100, samples, 2)
    assert len(events) == 1
    ev = events[0]
    assert ev['type'] == 'i2s_frame'
    assert (ev['bclk'], ev['ws'], ev['data']) == (4, 5, 6)
    assert (ev['rate'], ev['bits'], ev['channels'], ev['port']) == (44100, 16, 2, 0)
    assert struct.unpack('<4i', base64.b64decode(ev['pcm'])) == (100, -100, 200, -200)


def test_unrouted_clock_pads_are_reported_as_none():
    host, events = _host({})
    host.tx_cb(1, 32, 2, 16000, (ctypes.c_int32 * 2)(1, 2), 1)
    assert (events[0]['bclk'], events[0]['ws'], events[0]['data']) == (None, None, None)


def test_rx_pull_serves_pushed_samples_and_asks_again_when_dry():
    s = S3_I2S_SIGNALS[0]
    host, events = _host({10: s['rx_bclk'], 11: s['rx_ws']})
    out = (ctypes.c_int32 * 8)()
    # Nothing pushed yet: zero frames, and one request for audio (not one per call).
    assert host.rx_cb(0, 32, 2, 16000, out, 4) == 0
    assert host.rx_cb(0, 32, 2, 16000, out, 4) == 0
    reqs = [e for e in events if e['type'] == 'i2s_rx_request']
    assert len(reqs) == 1 and (reqs[0]['bclk'], reqs[0]['ws']) == (10, 11)
    pcm = base64.b64encode(struct.pack('<6i', 1, -1, 2, -2, 3, -3)).decode()
    assert host.push_rx(0, 16000, 2, pcm) == 3
    assert host.rx_cb(0, 32, 2, 16000, out, 4) == 3
    assert list(out[:6]) == [1, -1, 2, -2, 3, -3]


def test_rx_falls_back_to_tx_clock_pads_in_duplex():
    s = S3_I2S_SIGNALS[0]
    host, _ = _host({7: s['tx_bclk'], 8: s['tx_ws']})
    pins = host.pins(0, 'rx')
    assert (pins['bclk'], pins['ws']) == (7, 8)
