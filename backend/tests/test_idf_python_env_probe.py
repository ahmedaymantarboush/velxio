"""A tree with no python venv must be reported, not configured with a python that lacks
the component manager (which fails with an empty cmake error)."""
import os
import stat
from pathlib import Path

from app.services import idf_discovery as d


def _fake_python(dirpath: Path, ok: bool) -> None:
    dirpath.mkdir(parents=True, exist_ok=True)
    exe = dirpath / "python3"
    exe.write_text("#!/bin/sh\nexit %d\n" % (0 if ok else 1))
    exe.chmod(exe.stat().st_mode | stat.S_IEXEC)


def test_no_venv_and_python_without_component_manager_is_not_ok(tmp_path: Path) -> None:
    _fake_python(tmp_path / "bin", ok=False)
    assert d.python_env_ok({"PATH": str(tmp_path / "bin")}) is False


def test_no_venv_but_path_python_has_component_manager_is_ok(tmp_path: Path) -> None:
    _fake_python(tmp_path / "bin", ok=True)
    assert d.python_env_ok({"PATH": str(tmp_path / "bin")}) is True


def test_no_venv_and_no_python_is_not_ok(tmp_path: Path) -> None:
    assert d.python_env_ok({"PATH": str(tmp_path / "empty")}) is False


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
