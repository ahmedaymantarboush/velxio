"""A tree with no python venv must be reported, not configured with a python that lacks
the component manager (which fails with an empty cmake error)."""
import os
import stat
import sys as _sys
from pathlib import Path

import pytest

from app.services import idf_discovery as d


def _fake_python(dirpath: Path, ok: bool) -> None:
    d._PROBE_CACHE.clear()
    dirpath.mkdir(parents=True, exist_ok=True)
    exe = dirpath / "python3"
    exe.write_text("#!/bin/sh\nexit %d\n" % (0 if ok else 1))
    exe.chmod(exe.stat().st_mode | stat.S_IEXEC)


@pytest.mark.skipif(_sys.platform == "win32", reason="sh stub interpreters")
def test_no_venv_and_python_without_component_manager_is_not_ok(tmp_path: Path) -> None:
    _fake_python(tmp_path / "bin", ok=False)
    assert d.python_env_ok({"PATH": str(tmp_path / "bin")}) is False


@pytest.mark.skipif(_sys.platform == "win32", reason="sh stub interpreters")
def test_no_venv_but_path_python_has_component_manager_is_ok(tmp_path: Path) -> None:
    _fake_python(tmp_path / "bin", ok=True)
    assert d.python_env_ok({"PATH": str(tmp_path / "bin")}) is True


@pytest.mark.skipif(_sys.platform == "win32", reason="sh stub interpreters")
def test_no_venv_and_no_python_is_not_ok(tmp_path: Path) -> None:
    assert d.python_env_ok({"PATH": str(tmp_path / "empty")}) is False


@pytest.mark.skipif(_sys.platform == "win32", reason="sh stub interpreters")
def test_missing_python_env_asks_with_install_command(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "esp-idf"
    root.mkdir()
    monkeypatch.setattr(d, "idf_export_env", lambda p: {"PATH": "/nonexistent"})
    monkeypatch.setattr(d, "get_consent", lambda kind, p: None)
    try:
        d.idf_env_auto(str(root), "esp32s3")
    except d.IdfConsentNeeded as exc:
        assert "./install.sh esp32s3" in str(exc)
        assert str(root) in str(exc)
    else:
        raise AssertionError("expected IdfConsentNeeded")


@pytest.mark.skipif(_sys.platform == "win32", reason="sh stub interpreters")
def test_own_venv_on_path_is_ignored(tmp_path: Path, monkeypatch) -> None:
    import sys
    venv = tmp_path / "venv"
    _fake_python(venv / "bin", ok=False)
    good = tmp_path / "good"
    _fake_python(good, ok=True)
    monkeypatch.setattr(sys, "prefix", str(venv))
    d._PROBE_CACHE.clear()
    path = os.pathsep.join([str(venv / "bin"), str(good)])
    assert d.python_env_ok({"PATH": path}) is True


@pytest.mark.skipif(_sys.platform == "win32", reason="sh stub interpreters")
def test_virtual_env_var_entries_are_ignored(tmp_path: Path, monkeypatch) -> None:
    venv = tmp_path / "act"
    _fake_python(venv / "bin", ok=False)
    good = tmp_path / "good"
    _fake_python(good, ok=True)
    monkeypatch.setenv("VIRTUAL_ENV", str(venv))
    d._PROBE_CACHE.clear()
    assert d.python_env_ok({"PATH": os.pathsep.join([str(venv / "bin"), str(good)])}) is True


@pytest.mark.skipif(_sys.platform == "win32", reason="sh stub interpreters")
def test_bare_python_is_probed_before_python3(tmp_path: Path) -> None:
    b = tmp_path / "bin"
    b.mkdir()
    for name, ok in (("python", True), ("python3", False)):
        e = b / name
        e.write_text("#!/bin/sh\nexit %d\n" % (0 if ok else 1))
        e.chmod(0o755)
    d._PROBE_CACHE.clear()
    assert d.python_env_ok({"PATH": str(b)}) is True


@pytest.mark.skipif(_sys.platform == "win32", reason="sh stub interpreters")
def test_python_env_prefers_trees_own_minor(tmp_path: Path) -> None:
    for n in ("idf6.1_py3.14_env", "idf6.2_py3.15_env"):
        (tmp_path / "python_env" / n / "bin").mkdir(parents=True)
        (tmp_path / "python_env" / n / "bin" / "python").write_text("")
    assert d._python_env(str(tmp_path), 6, "6.1.0").endswith("idf6.1_py3.14_env")
    assert d._python_env(str(tmp_path), 6, "6.2.0").endswith("idf6.2_py3.15_env")
    assert d._python_env(str(tmp_path), 6, "6.3.0").endswith("idf6.2_py3.15_env")
    assert d._python_env(str(tmp_path), 6, None).endswith("idf6.2_py3.15_env")
