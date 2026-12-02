import os, stat
import sys as _sys
from pathlib import Path

import pytest
from app.services import idf_discovery as d


def _py(path: Path, ok: bool) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\nexit %d\n" % (0 if ok else 1))
    path.chmod(path.stat().st_mode | stat.S_IEXEC)


@pytest.mark.skipif(_sys.platform == "win32", reason="sh stub interpreters")
def test_install_child_env_drops_ambient_idf_and_venv(monkeypatch) -> None:
    monkeypatch.setenv("IDF_PYTHON_ENV_PATH", "/x/idf6.2_py3.15_env")
    monkeypatch.setenv("VIRTUAL_ENV", "/x/venv")
    monkeypatch.setenv("IDF_DEACTIVATE_FILE_PATH", "/x/d")
    inst = d.IdfInstall(path="/t/esp-idf", version="6.1.0", major=6, source="explicit",
                        tools_path="/t/tools", python_env=None, has_export=True)
    env = d._clean_install_env(inst)
    for k in ("IDF_PYTHON_ENV_PATH", "VIRTUAL_ENV", "IDF_DEACTIVATE_FILE_PATH"):
        assert k not in env
    assert env["IDF_PATH"] == "/t/esp-idf" and env["IDF_TOOLS_PATH"] == "/t/tools"


@pytest.mark.skipif(_sys.platform == "win32", reason="sh stub interpreters")
def test_named_venv_with_unusual_layout_is_ok_when_interpreter_imports(tmp_path: Path) -> None:
    venv = tmp_path / "idf6.1_py3.14_env"
    _py(venv / "bin" / "python", ok=True)          # no site-packages dir at all
    d._PROBE_CACHE.clear()
    assert d.python_env_ok({"IDF_PYTHON_ENV_PATH": str(venv)}) is True


@pytest.mark.skipif(_sys.platform == "win32", reason="sh stub interpreters")
def test_named_venv_whose_interpreter_cannot_import_is_not_ok(tmp_path: Path) -> None:
    venv = tmp_path / "idf6.1_py3.14_env"
    _py(venv / "bin" / "python", ok=False)
    d._PROBE_CACHE.clear()
    assert d.python_env_ok({"IDF_PYTHON_ENV_PATH": str(venv)}) is False


def test_install_child_env_strips_own_venv_from_path_and_drops_msystem(monkeypatch, tmp_path: Path) -> None:
    import sys
    venv = tmp_path / "ours"
    (venv / "bin").mkdir(parents=True)
    monkeypatch.setattr(sys, "prefix", str(venv))
    monkeypatch.setenv("MSYSTEM", "MINGW64")
    monkeypatch.setenv("PATH", os.pathsep.join([str(venv / "bin"), "/usr/bin"]))
    inst = d.IdfInstall(path="/t/esp-idf", version="6.1.0", major=6, source="explicit",
                        tools_path=None, python_env=None, has_export=True)
    env = d._clean_install_env(inst)
    assert str(venv / "bin") not in env["PATH"].split(os.pathsep)
    assert "/usr/bin" in env["PATH"].split(os.pathsep)
    assert "MSYSTEM" not in env


def test_install_child_env_has_no_idf_state_even_if_our_process_exported_it(monkeypatch) -> None:
    # idf_export_env results can end up in os.environ via the compiler; the install child must not see them
    for k, v in (("IDF_PYTHON_ENV_PATH", "/h/idf5.5_py3.15_env"), ("ESP_IDF_VERSION", "5.5"),
                 ("IDF_DEACTIVATE_FILE_PATH", "/tmp/x")):
        monkeypatch.setenv(k, v)
    inst = d.IdfInstall(path="/t/esp-idf", version="6.1.0", major=6, source="explicit",
                        tools_path="/t/tools", python_env="/t/tools/python_env/idf6.1_py3.14_env", has_export=True)
    env = d._clean_install_env(inst)
    assert not any(k in env for k in ("IDF_PYTHON_ENV_PATH", "ESP_IDF_VERSION", "IDF_DEACTIVATE_FILE_PATH"))
