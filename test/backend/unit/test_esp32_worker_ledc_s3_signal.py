"""test_esp32_worker_ledc_s3_signal.py: an ESP32-S3 LEDC channel reaches its pad.

The S3 has one bank of 8 low-speed LEDC channels on GPIO-matrix signals 73..80;
the classic ESP32 has HS 71..78 and LS 79..86. The worker only watched 71..86 on
GPIO 0..39 and let the tab turn channel -> signal with the classic table, so an
S3 channel 0 (a motor on GPIO5, the RCD1027) never found its pad. The worker now
names the signal and the carrier frequency in each ledc_duty event.

Real-engine reference (esp32s3-picsimlab, ledc_motor fixture, 20 kHz, 10 bit,
GPIO5): gpio_routing {gpio 5, signal 73}, ledc_duty channel 0 duty 25.02 / 50.05
/ 75.07 / 100, and the timer 0 register 0x02003e8a (CLK_DIV 1000 = 3.90625,
DUTY_RES 10 -> 80 MHz / (3.90625 * 1024) = 20 kHz).
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

pytest.importorskip('wasmtime', reason='the custom-chip runtime needs wasmtime')

from .test_board_buses_repro_worker import Worker  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'backend'))
from app.services.esp32_signals import (  # noqa: E402
    ledc_carrier_hz, ledc_layout)

S3_BASE = 0x60019000
CLASSIC_BASE = 0x3FF59000


def test_s3_signals_are_73_to_80_and_classic_unchanged():
    s3 = ledc_layout('esp32s3-picsimlab')
    assert [s3.signal_for_channel(c) for c in range(8)] == list(range(73, 81))
    assert s3.channel_for_signal(73) == 0
    assert s3.channel_for_signal(71) is None
    classic = ledc_layout('esp32-picsimlab')
    assert classic.signal_for_channel(0) == 71
    assert classic.signal_for_channel(8) == 79
    assert classic.signal_for_channel(15) == 86


def test_carrier_from_the_real_timer_register():
    assert ledc_carrier_hz(0x02003E8A, False, True) == pytest.approx(20000.0)
    # 5 kHz at 8 bits on the APB clock: div = 80e6 / (5000 * 256) = 62.5 -> 0x3E80
    assert ledc_carrier_hz((0x3E80 << 4) | 8 | (1 << 25), True, False) == pytest.approx(5000.0)
    assert ledc_carrier_hz(0, False, True) is None


@pytest.fixture
def s3(tmp_path):
    w = Worker(tmp_path, machine='esp32s3-picsimlab', extra_env={'BB_FAKE_PHYS': '1'})
    w.boot()
    yield w
    w.close()


def duty_events(w: Worker):
    return [e for e in w.events('ledc_duty')]


def test_s3_duty_event_names_signal_73_and_the_carrier(s3):
    s3.guest('matrix', out_sel={'5': 73})
    # CH0_CONF0 -> timer 0; timer 0 CONF as the real engine holds it
    s3.guest('phys', words={S3_BASE + 0x00: 0x14, S3_BASE + 0xA0: 0x02003E8A})
    s3.guest('ledc', channel=0, duty=50.05)
    assert s3.wait_for(lambda: duty_events(s3), 3.0), 'no ledc_duty'
    ev = duty_events(s3)[-1]
    assert ev['channel'] == 0 and ev['signal_id'] == 73
    assert ev['freq_hz'] == pytest.approx(20000.0)
    assert ev['duty_pct'] == pytest.approx(50.05)
    # the pad is announced on the matrix with the S3's signal id
    assert s3.wait_for(lambda: s3.events('gpio_routing'), 3.0)
    assert {'type': 'gpio_routing', 'gpio': 5, 'signal_id': 73} in [
        {k: e[k] for k in ('type', 'gpio', 'signal_id')} for e in s3.events('gpio_routing')]


def test_s3_duty_slots_8_to_15_name_no_signal(s3):
    s3.guest('matrix', out_sel={'5': 73})
    s3.guest('ledc', channel=8, duty=100.0)
    assert s3.wait_for(lambda: duty_events(s3), 3.0)
    ev = duty_events(s3)[-1]
    assert ev['channel'] == 8 and ev['signal_id'] == -1 and 'freq_hz' not in ev


def test_s3_pad_above_gpio39_is_seen(s3):
    s3.guest('matrix', out_sel={'45': 74})
    s3.guest('ledc', channel=1, duty=10.0)
    assert s3.wait_for(lambda: any(e['gpio'] == 45 for e in s3.events('gpio_routing')), 3.0)


def test_s3_second_timer_selected_by_the_channel(s3):
    s3.guest('matrix', out_sel={'6': 74})
    # channel 1 on timer 2 (CONF0 bits 1:0), 1 kHz at 10 bit: div = 80e6/(1000*1024) = 78.125 -> 20000
    s3.guest('phys', words={S3_BASE + 0x14: 0x2, S3_BASE + 0xA0 + 2 * 8: (20000 << 4) | 10})
    s3.guest('ledc', channel=1, duty=30.0)
    assert s3.wait_for(lambda: duty_events(s3), 3.0)
    assert duty_events(s3)[-1]['freq_hz'] == pytest.approx(1000.0)


def test_classic_keeps_its_signal_window_and_names_the_signal(tmp_path):
    w = Worker(tmp_path, extra_env={'BB_FAKE_PHYS': '1'})
    w.boot()
    try:
        w.guest('matrix', out_sel={'13': 71})
        w.guest('phys', words={CLASSIC_BASE + 0x00: 0x0, CLASSIC_BASE + 0x140: (0x3E80 << 4) | 8 | (1 << 25)})
        w.guest('ledc', channel=0, duty=7.36)
        assert w.wait_for(lambda: duty_events(w), 3.0)
        ev = duty_events(w)[-1]
        assert ev['signal_id'] == 71 and ev['freq_hz'] == pytest.approx(5000.0)
    finally:
        w.close()


def test_a_library_without_physical_memory_access_still_reports_duty(tmp_path):
    w = Worker(tmp_path, machine='esp32s3-picsimlab')
    w.boot()
    try:
        w.guest('ledc', channel=0, duty=40.0)
        assert w.wait_for(lambda: duty_events(w), 3.0)
        ev = duty_events(w)[-1]
        assert ev['signal_id'] == 73 and 'freq_hz' not in ev
    finally:
        w.close()
