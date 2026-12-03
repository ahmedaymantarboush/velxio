"""Optional Docker compile mode (VELXIO_IDF_DOCKER). Off by default."""
import asyncio
import sys

import pytest

from app.services import espidf_compiler as ec
from app.services import idf_docker


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    for k in ('VELXIO_IDF_DOCKER', 'VELXIO_IDF_DOCKER_IMAGE', 'VELXIO_DOCKER_BIN'):
        monkeypatch.delenv(k, raising=False)


def test_off_by_default_and_default_image():
    assert not idf_docker.enabled()
    assert idf_docker.image() == 'espressif/idf:v6.1'
    assert idf_docker.image_tag() == 'v6.1'


@pytest.mark.parametrize('val,expected', [('1', True), ('true', True), ('On', True),
                                          ('0', False), ('', False), ('no', False)])
def test_enabled_values(monkeypatch, val, expected):
    monkeypatch.setenv('VELXIO_IDF_DOCKER', val)
    assert idf_docker.enabled() is expected


def test_image_override_and_tag(monkeypatch):
    monkeypatch.setenv('VELXIO_IDF_DOCKER_IMAGE', 'registry.local:5000/team/idf:v6.1.1')
    assert idf_docker.image_tag() == 'v6.1.1'
    monkeypatch.setenv('VELXIO_IDF_DOCKER_IMAGE', 'espressif/idf')
    assert idf_docker.image_tag() == 'latest'


def test_wrap_mounts_project_at_same_path(monkeypatch):
    monkeypatch.setenv('VELXIO_DOCKER_BIN', 'dock')
    cmd = idf_docker.wrap(['ninja', '-j4'], '/p/proj', '/p/proj/build')
    assert cmd[:2] == ['dock', 'run']
    assert 'type=bind,src=/p/proj,dst=/p/proj' in cmd
    assert '-v' not in cmd
    assert cmd[cmd.index('-w') + 1] == '/p/proj/build'
    assert 'VELXIO_PURE_SKETCH=1' in cmd
    assert cmd[-3:] == ['espressif/idf:v6.1', 'ninja', '-j4']
    if sys.platform.startswith('linux'):
        assert '--user' in cmd


def test_host_env_has_no_idf_variables(monkeypatch):
    monkeypatch.setenv('IDF_PATH', '/host/idf')
    monkeypatch.setenv('IDF_TOOLS_PATH', '/host/tools')
    env = idf_docker.host_env()
    assert 'IDF_PATH' not in env and 'IDF_TOOLS_PATH' not in env
    assert env['VELXIO_PURE_SKETCH'] == '1'


def test_signature_includes_image_only_in_docker_mode(monkeypatch):
    base = ec._idf_version_signature()
    monkeypatch.setenv('VELXIO_IDF_DOCKER', '1')
    a = ec._idf_version_signature()
    monkeypatch.setenv('VELXIO_IDF_DOCKER_IMAGE', 'espressif/idf:v6.1.1')
    b = ec._idf_version_signature()
    assert a != base and a != b


def test_docker_missing_is_a_clear_error(monkeypatch):
    monkeypatch.setenv('VELXIO_IDF_DOCKER', '1')
    monkeypatch.setenv('VELXIO_DOCKER_BIN', 'definitely-not-docker-xyz')
    r = asyncio.run(ec.ESPIDFCompiler().compile(
        [{'name': 'main.c', 'content': 'void app_main(void){}'}],
        'esp32:esp32:esp32s3', pure_idf=True))
    assert r['success'] is False and 'Docker' in r['error']


def test_arduino_sketch_is_refused_in_docker_mode(monkeypatch):
    monkeypatch.setenv('VELXIO_IDF_DOCKER', '1')
    monkeypatch.setenv('VELXIO_DOCKER_BIN', 'python3')  # exists on PATH
    r = asyncio.run(ec.ESPIDFCompiler().compile(
        [{'name': 'a.ino', 'content': 'void setup(){} void loop(){}'}],
        'esp32:esp32:esp32s3'))
    assert r['success'] is False and 'pure ESP-IDF' in r['error']


def test_extra_mount_and_passed_env():
    cmd = idf_docker.wrap(['cmake'], '/p', '/p/build', extra_mounts=['/c'],
                          pass_env={'IDF_COMPONENT_CACHE_PATH': '/c', 'CCACHE_READONLY': '1'})
    assert 'type=bind,src=/c,dst=/c' in cmd
    assert 'IDF_COMPONENT_CACHE_PATH=/c' in cmd and 'CCACHE_READONLY=1' in cmd


def test_mount_hint_only_for_mount_failures():
    assert 'VELXIO_BUILD_ROOT' in idf_docker.mount_hint('docker: Error ... Mounts denied: The path is not shared')
    assert idf_docker.mount_hint('ninja: build stopped') == ''


def test_windows_is_refused(monkeypatch):
    monkeypatch.setenv('VELXIO_IDF_DOCKER', '1')
    monkeypatch.setattr(idf_docker.sys, 'platform', 'win32')
    r = asyncio.run(ec.ESPIDFCompiler().compile(
        [{'name': 'main.c', 'content': 'void app_main(void){}'}],
        'esp32:esp32:esp32s3', pure_idf=True))
    assert r['success'] is False and 'Windows' in r['error']


def test_startup_warning_only_when_on(monkeypatch, caplog):
    import logging
    monkeypatch.delenv('VELXIO_IDF_DOCKER', raising=False)
    with caplog.at_level(logging.WARNING):
        ec.ESPIDFCompiler()
    assert 'Docker compile mode is ON' not in caplog.text
    caplog.clear()
    monkeypatch.setenv('VELXIO_IDF_DOCKER', '1')
    with caplog.at_level(logging.WARNING):
        ec.ESPIDFCompiler()
    assert 'Docker compile mode is ON' in caplog.text and 'espressif/idf:v6.1' in caplog.text
