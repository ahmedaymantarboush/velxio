"""Callback struct ABI: the I2S tail is appended after picsimlab_spi_event_batch."""
import ctypes

from app.services import esp32_worker as w


def test_i2s_tail_is_appended():
    base, ext = w._CallbacksT, w._CallbacksI2sT
    assert ext.picsimlab_spi_event_batch.offset == base.picsimlab_spi_event_batch.offset
    assert ext.picsimlab_i2s_tx_event.offset == ctypes.sizeof(base)
    assert ext.picsimlab_i2s_rx_pull.offset == ctypes.sizeof(base) + ctypes.sizeof(ctypes.c_void_p)


# ── Where the patched library is looked for ──────────────────────────────────
#
# The I2S wiring only exists in a libqemu built from qemu-patches/, and that
# build is found through VELXIO_QEMU_I2S_LIB / VELXIO_QEMU_I2S_PATH. What these
# hold: the patched file is used when it is pointed at, an explicit
# QEMU_ESP32_LIB still wins over it, the RISC-V library never picks it up, and
# with nothing set the resolution is exactly what it was before.

import os

import pytest

from app.services import esp32_lib_manager as m


@pytest.fixture
def clean_env(monkeypatch):
    for var in ('QEMU_ESP32_LIB', 'QEMU_RISCV32_LIB', 'VELXIO_QEMU_PATH',
                'VELXIO_QEMU_I2S_LIB', 'VELXIO_QEMU_I2S_PATH'):
        monkeypatch.delenv(var, raising=False)
    return monkeypatch


def test_the_patched_file_is_used_for_the_xtensa_library(clean_env, tmp_path):
    patched = tmp_path / 'libqemu-xtensa.so'
    patched.write_bytes(b'\x7fELF')
    clean_env.setenv('VELXIO_QEMU_I2S_LIB', str(patched))
    assert m.lib_xtensa_path() == str(patched)


def test_the_patched_directory_is_used_when_it_holds_the_name(clean_env, tmp_path):
    (tmp_path / 'libqemu-xtensa.so').write_bytes(b'\x7fELF')
    clean_env.setenv('VELXIO_QEMU_I2S_PATH', str(tmp_path))
    assert m.lib_xtensa_path() == str(tmp_path / 'libqemu-xtensa.so')


def test_an_explicit_qemu_esp32_lib_wins_over_the_patched_one(clean_env, tmp_path):
    chosen = tmp_path / 'stock.so'
    chosen.write_bytes(b'\x7fELF')
    patched = tmp_path / 'patched.so'
    patched.write_bytes(b'\x7fELF')
    clean_env.setenv('QEMU_ESP32_LIB', str(chosen))
    clean_env.setenv('VELXIO_QEMU_I2S_LIB', str(patched))
    assert m.lib_xtensa_path() == str(chosen)


def test_the_riscv_library_ignores_the_i2s_variables(clean_env, tmp_path):
    (tmp_path / 'libqemu-riscv32.so').write_bytes(b'\x7fELF')
    clean_env.setenv('VELXIO_QEMU_I2S_PATH', str(tmp_path))
    assert m.lib_riscv_path() == ''


def test_a_path_that_points_at_nothing_falls_through(clean_env, tmp_path):
    clean_env.setenv('VELXIO_QEMU_I2S_LIB', str(tmp_path / 'absent.so'))
    assert m.lib_xtensa_path() == ''


# ── Reading the export table ────────────────────────────────────────────────

LIBC = '/lib/x86_64-linux-gnu/libc.so.6'


@pytest.mark.skipif(not os.path.isfile(LIBC), reason='no x86-64 libc here')
def test_elf_exports_reads_a_real_shared_object():
    names = m._elf_exports(LIBC)
    assert names and 'malloc' in names


@pytest.mark.skipif(not os.path.isfile(LIBC), reason='no x86-64 libc here')
def test_a_library_without_the_symbol_is_a_stock_library():
    assert m.i2s_abi(LIBC) == 0


def test_a_missing_file_answers_zero(clean_env, tmp_path):
    assert m.i2s_abi(str(tmp_path / 'absent.so')) == 0


def test_capability_names_the_reason(clean_env, tmp_path):
    assert m.i2s_capability()['reason'] == 'libqemu-missing'
    stock = tmp_path / 'stock.so'
    stock.write_bytes(b'\x7fELF' + b'\x00' * 64)   # ELF magic, no sections
    clean_env.setenv('VELXIO_QEMU_I2S_LIB', str(stock))
    cap = m.i2s_capability()
    assert cap['reason'] == 'libqemu-without-i2s' and cap['available'] is False
    assert 'VELXIO_QEMU_I2S_LIB' in cap['how_to_enable']
