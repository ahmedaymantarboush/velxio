"""The camera slaves tell the worker once when the guest first addresses them
(that is esp_camera_init), so the webcam starts then and not at run start."""
from app.services.esp32_ov2640 import ov2640_slave
from app.services.esp32_ov3660 import ov3660_slave

I2C_START_SEND = 0x01  # value is irrelevant: any event counts as the first access


def _fires(make):
    slave = make({})
    calls = []
    slave.on_first_access = lambda: calls.append(1)
    assert calls == []  # building/attaching the sensor must not fire it
    slave.handle_event(0x03)
    slave.handle_event(0x03)
    slave.handle_event(0x01)
    return calls


def test_ov2640_fires_once_on_first_guest_access():
    assert _fires(ov2640_slave) == [1]


def test_ov3660_fires_once_on_first_guest_access():
    assert _fires(ov3660_slave) == [1]


def test_callback_error_does_not_break_the_bus():
    s = ov2640_slave({})
    def boom():
        raise RuntimeError('x')
    s.on_first_access = boom
    s.handle_event(0x03)
