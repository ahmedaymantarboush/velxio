"""A cmake configure failure must say why, and a half-root-owned component
cache must not be trusted."""
import os
from pathlib import Path

from app.services import espidf_compiler as mod


def test_summary_finds_reason_on_stdout_when_stderr_has_only_the_header() -> None:
    stderr = "The no-dev option is deprecated.\nCMake Error at build.cmake:633 (message):\n"
    stdout = "-- foo\nERROR: [Errno 13] Permission denied: '/x/ComponentManager/cache'\n-- bar"
    out = mod._cmake_failure_summary(stdout, stderr)
    assert "Permission denied" in out
    assert "CMake Error at build.cmake:633" in out
    assert "-- foo" not in out


def test_summary_empty_for_clean_output() -> None:
    assert mod._cmake_failure_summary("-- Configuring done", "") == ""


def test_cache_with_unwritable_lock_file_is_not_usable(tmp_path: Path, monkeypatch) -> None:
    cache = tmp_path / "ComponentManager"
    cache.mkdir()
    lock = cache / mod._COMPONENT_LOCK_NAME
    lock.write_text("")
    assert mod._cache_dir_usable(cache) is True
    real = os.access
    monkeypatch.setattr(mod.os, "access",
                        lambda path, mode: False if str(path) == str(lock) else real(path, mode))
    assert mod._cache_dir_usable(cache) is False


def test_cache_with_unwritable_entry_inside_is_not_usable(tmp_path: Path, monkeypatch) -> None:
    cache = tmp_path / "ComponentManager"
    (cache / "components").mkdir(parents=True)
    (cache / "components" / "blob").write_text("x")
    real = os.access
    monkeypatch.setattr(mod.os, "access",
                        lambda path, mode: False if str(path).endswith("blob") else real(path, mode))
    assert mod._cache_dir_usable(cache) is False


def test_pin_falls_back_when_cache_is_half_root_owned(tmp_path: Path, monkeypatch) -> None:
    home = tmp_path / "home"
    cache = home / "Library" / "Caches" / "Espressif" / "ComponentManager"
    cache.mkdir(parents=True)
    lock = cache / mod._COMPONENT_LOCK_NAME
    lock.write_text("")
    monkeypatch.setattr(mod.sys, "platform", "darwin")
    monkeypatch.setenv("VELXIO_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.delenv("IDF_COMPONENT_CACHE_PATH", raising=False)
    real = os.access
    monkeypatch.setattr(mod.os, "access",
                        lambda path, mode: False if str(path) == str(lock) else real(path, mode))
    env = {"HOME": str(home)}
    mod._pin_component_cache(env)
    assert env["IDF_COMPONENT_CACHE_PATH"] == str(tmp_path / "state" / "component-cache")


def test_summary_keeps_first_three_and_last_nine() -> None:
    from app.services import espidf_compiler as c
    out = "\n".join(f"error {i}" for i in range(30))
    lines = c._cmake_failure_summary(out, "").splitlines()
    assert lines[:3] == ["error 0", "error 1", "error 2"]
    assert lines[3:] == [f"error {i}" for i in range(21, 30)]
    assert len(lines) == 12
