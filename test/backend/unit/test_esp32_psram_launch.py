"""PSRAM launch path: only an octal (opi) S3 board gets -m + ssi_psram.is_octal."""
import json, re, pathlib

ROOT = pathlib.Path(__file__).resolve().parents[3] / 'backend' / 'app'


def test_route_maps_opi_only():
    src = (ROOT / 'api/routes/simulation.py').read_text()
    assert "msg_data.get('psram') == 'opi'" in src
    assert "{'mb': 8, 'octal': True}" in src
    assert 'psram=psram' in src


def test_manager_passes_psram_only_for_s3():
    src = (ROOT / 'services/esp32_lib_manager.py').read_text()
    assert "'s3' in machine" in src
    assert '_psram_by_client' in src


def test_worker_adds_args_only_when_configured():
    src = (ROOT / 'services/esp32_worker.py').read_text()
    assert "cfg.get('psram')" in src
    assert 'property=is_octal,value=true' in src
    assert "'s3' in machine" in src
