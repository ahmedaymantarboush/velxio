"""idf_tools.py export wants every target's tools when the tree has no target record.
A user with only esp32s3 installed must not be sent to a 1 GB reinstall."""
import json
import os
from pathlib import Path

from app.services import idf_discovery as d


def _inst(tmp: Path, tools: Path) -> "d.IdfInstall":
    return d.IdfInstall(path=str(tmp / "esp-idf"), version="6.1.0", major=6, source="explicit",
                        tools_path=str(tools), python_env=None, has_export=True)


def test_overlay_records_requested_targets_and_links_the_real_tools(tmp_path: Path) -> None:
    tools = tmp_path / "tools-root"
    (tools / "tools").mkdir(parents=True)
    (tools / "python_env").mkdir()
    (tools / "idf-env.json").write_text('{"idfInstalled": {}}')
    ov = d._targets_overlay(_inst(tmp_path, tools), str(tools), ["esp32s3"])
    assert ov
    try:
        rec = json.loads(Path(ov, "idf-env.json").read_text())["idfInstalled"]
        key = f"{tmp_path / 'esp-idf'}-v6.1"
        assert rec[key]["targets"] == ["esp32s3"] and rec[key]["version"] == "6.1"
        assert os.path.realpath(Path(ov, "tools")) == os.path.realpath(tools / "tools")
        assert os.path.realpath(Path(ov, "python_env")) == os.path.realpath(tools / "python_env")
        # the user's own record is untouched
        assert (tools / "idf-env.json").read_text() == '{"idfInstalled": {}}'
    finally:
        import shutil
        shutil.rmtree(ov, ignore_errors=True)


def test_auto_uses_scoped_export_instead_of_installing(tmp_path: Path, monkeypatch) -> None:
    calls = []

    def fake_export(inst, timeout=90, targets=None):
        calls.append(targets)
        if not targets:
            raise d.IdfEnvError("tool riscv32-esp-elf-gdb has no installed versions")
        return {"PATH": "/x", "IDF_PYTHON_ENV_PATH": ""}

    monkeypatch.setattr(d, "idf_export_env", fake_export)
    monkeypatch.setattr(d, "python_env_ok", lambda env: True)
    monkeypatch.setattr(d, "install_tools", lambda *a, **k: (_ for _ in ()).throw(AssertionError("must not install")))
    monkeypatch.setattr(d, "get_consent", lambda kind, p: True)   # even with consent: nothing to install
    logs = []
    env = d.idf_env_auto(str(tmp_path), "esp32s3", log=logs.append)
    assert env["PATH"] == "/x"
    assert calls == [None, ["esp32s3"]]
    assert any("other targets are not required" in l for l in logs)


def test_auto_still_installs_when_the_needed_target_is_missing(tmp_path: Path, monkeypatch) -> None:
    def fake_export(inst, timeout=90, targets=None):
        raise d.IdfEnvError("tool xtensa-esp-elf has no installed versions")

    installed = []
    monkeypatch.setattr(d, "idf_export_env", fake_export)
    monkeypatch.setattr(d, "get_consent", lambda kind, p: True)
    monkeypatch.setattr(d, "install_tools", lambda *a, **k: installed.append(a))
    try:
        d.idf_env_auto(str(tmp_path), "esp32s3", log=lambda *_: None)
    except d.IdfEnvError:
        pass                      # the fake never really installs; the final export still fails
    assert installed


def test_auto_without_consent_still_asks_when_the_needed_target_is_missing(tmp_path: Path, monkeypatch) -> None:
    def fake_export(inst, timeout=90, targets=None):
        raise d.IdfEnvError("tool xtensa-esp-elf has no installed versions")

    monkeypatch.setattr(d, "idf_export_env", fake_export)
    monkeypatch.setattr(d, "get_consent", lambda kind, p: None)
    try:
        d.idf_env_auto(str(tmp_path), "esp32s3", log=lambda *_: None)
    except d.IdfConsentNeeded:
        pass
    else:
        raise AssertionError("expected IdfConsentNeeded")
