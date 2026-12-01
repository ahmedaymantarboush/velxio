"""Callback struct ABI: the I2S tail is appended after picsimlab_spi_event_batch."""
import ctypes

from app.services import esp32_worker as w


def test_i2s_tail_is_appended():
    base, ext = w._CallbacksT, w._CallbacksI2sT
    assert ext.picsimlab_spi_event_batch.offset == base.picsimlab_spi_event_batch.offset
    assert ext.picsimlab_i2s_tx_event.offset == ctypes.sizeof(base)
    assert ext.picsimlab_i2s_rx_pull.offset == ctypes.sizeof(base) + ctypes.sizeof(ctypes.c_void_p)
