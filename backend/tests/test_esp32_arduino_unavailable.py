"""The slim Docker image has no arduino-esp32 core: an ESP32 .ino sketch gets
a clear refusal (VELXIO_NO_ESP32_ARDUINO=1), and nothing else changes."""
from types import SimpleNamespace

import pytest

from app.api.routes import compile as compile_route

ESP = "esp32:esp32:esp32s3"
INO = [{"name": "sketch.ino", "content": "void setup(){}\nvoid loop(){}\n"}]
IDF_C = [{"name": "main.c", "content": "void app_main(void){}\n"}]


@pytest.fixture
def no_core(monkeypatch):
    monkeypatch.setattr(compile_route.espidf_compiler, "has_arduino", False, raising=False)
    monkeypatch.setattr(compile_route.espidf_compiler, "has_arduino5", False, raising=False)
    monkeypatch.setenv("VELXIO_NO_ESP32_ARDUINO", "1")


def _req(fqbn=ESP):
    return SimpleNamespace(board_fqbn=fqbn)


def test_ino_on_esp32_is_refused_with_a_clear_message(no_core):
    msg = compile_route._esp32_arduino_unavailable_message(_req(), INO, False)
    assert msg and "Arduino (.ino) sketches for ESP32" in msg and "ESP-IDF 6.1" in msg


def test_app_main_program_is_not_refused(no_core):
    assert compile_route._esp32_arduino_unavailable_message(_req(), IDF_C, False) is None


def test_pure_idf_language_is_not_refused(no_core):
    assert compile_route._esp32_arduino_unavailable_message(_req(), INO, True) is None


def test_other_boards_are_not_refused(no_core):
    assert compile_route._esp32_arduino_unavailable_message(_req("arduino:avr:uno"), INO, False) is None


def test_env_var_unset_changes_nothing(no_core, monkeypatch):
    monkeypatch.delenv("VELXIO_NO_ESP32_ARDUINO")
    assert compile_route._esp32_arduino_unavailable_message(_req(), INO, False) is None


def test_installed_core_is_not_refused(no_core, monkeypatch):
    monkeypatch.setattr(compile_route.espidf_compiler, "has_arduino5", True, raising=False)
    assert compile_route._esp32_arduino_unavailable_message(_req(), INO, False) is None
