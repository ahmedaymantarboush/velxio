"""IDF environment is derived by Velxio on every build, not inherited from a sourced shell.

The user-facing bug: after closing the terminal, ./run.sh builds failed with
"ESP_ROM_ELF_DIR not defined" and git-submodule warnings, because export.sh had not been sourced
in the new shell. These tests run in clean-environment subprocesses (``env -i``) so an ambient
export.sh cannot hide a regression.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

from app.services import idf_discovery

BACKEND = Path(__file__).resolve().parents[1]
REAL_IDFS = [p for p in sorted(Path.home().glob('esp/esp-idf-v*')) + sorted(Path.home().glob('.espressif/v*/esp-idf'))
             if (p / 'tools' / 'idf_tools.py').is_file()]


def _clean_run(code: str, extra: dict | None = None, timeout: int = 180) -> subprocess.CompletedProcess:
    env = {'HOME': str(Path.home()), 'PATH': '/usr/bin:/bin', 'PYTHONPATH': str(BACKEND), **(extra or {})}
    return subprocess.run([sys.executable, '-c', textwrap.dedent(code)], env=env, cwd=str(BACKEND),
                          capture_output=True, text=True, timeout=timeout)


def _installed(idf: Path) -> bool:
    try:
        idf_discovery.idf_export_env(str(idf))
        return True
    except idf_discovery.IdfEnvError:
        return False


@pytest.mark.skipif(not REAL_IDFS, reason='no ESP-IDF tree on this machine')
def test_clean_shell_gets_the_full_export_environment() -> None:
    idf = next((p for p in REAL_IDFS if _installed(p)), None)
    if idf is None:
        pytest.skip('no ESP-IDF tree with installed tools')
    r = _clean_run('''
        import json, os
        from app.services import idf_discovery as d
        assert 'ESP_ROM_ELF_DIR' not in os.environ and 'IDF_PYTHON_ENV_PATH' not in os.environ
        print(json.dumps(d.idf_export_env(os.environ['VELXIO_IDF_PATH'])))
    ''', {'VELXIO_IDF_PATH': str(idf)})
    assert r.returncode == 0, r.stderr
    env = json.loads(r.stdout.strip().splitlines()[-1])
    assert env['IDF_PATH'] == str(idf)
    assert Path(env['ESP_ROM_ELF_DIR']).is_dir()
    assert Path(env['IDF_PYTHON_ENV_PATH']).is_dir()
    assert 'ESP_IDF_VERSION' in env
    assert any('xtensa-esp' in p or 'riscv32-esp' in p for p in env['PATH'].split(os.pathsep))


@pytest.mark.skipif(not REAL_IDFS, reason='no ESP-IDF tree on this machine')
def test_build_env_in_a_clean_shell_has_what_gen_gdbinit_needs() -> None:
    idf = next((p for p in REAL_IDFS if _installed(p)), None)
    if idf is None:
        pytest.skip('no ESP-IDF tree with installed tools')
    r = _clean_run('''
        import json, os
        from app.services.espidf_compiler import ESPIDFCompiler as EspIdfCompiler
        c = EspIdfCompiler()
        e = c._build_env('esp32s3', pure_idf=True)
        print(json.dumps({k: e.get(k) for k in ('IDF_PATH', 'ESP_ROM_ELF_DIR', 'IDF_PYTHON_ENV_PATH', 'IDF_TARGET')}))
    ''', {'VELXIO_IDF_PATH': str(idf), 'VELXIO_IDF_SUBMODULES': 'off'})
    assert r.returncode == 0, r.stderr[-800:]
    e = json.loads(r.stdout.strip().splitlines()[-1])
    assert e['IDF_PATH'] in {str(p) for p in REAL_IDFS} and e['IDF_TARGET'] == 'esp32s3'
    assert e['ESP_ROM_ELF_DIR'] and Path(e['ESP_ROM_ELF_DIR']).is_dir()


def _fake_idf(tmp: Path, tools: Path) -> Path:
    """An IDF-shaped tree whose idf_tools.py needs `install` before `export` works."""
    idf = tmp / 'esp-idf-v5.9.0'
    (idf / 'tools').mkdir(parents=True)
    (idf / 'version.txt').write_text('v5.9.0\n')
    (idf / 'tools' / 'idf.py').write_text('')
    (idf / 'tools' / 'idf_tools.py').write_text(textwrap.dedent('''
        import os, sys
        marker = os.path.join(os.environ["IDF_TOOLS_PATH"], "installed")
        if sys.argv[1] == "install":
            assert "--targets" in sys.argv
            os.makedirs(os.environ["IDF_TOOLS_PATH"], exist_ok=True)
            open(marker, "w").write(" ".join(sys.argv))
        elif sys.argv[1] == "install-python-env":
            open(marker + "-py", "w").write("x")
        elif sys.argv[1] == "export":
            if not os.path.exists(marker):
                print("ERROR: tool xtensa-esp-elf has no installed versions. Please run install", file=sys.stderr)
                sys.exit(1)
            t = os.environ["IDF_TOOLS_PATH"]
            print("Using a supported version of tool cmake found in PATH: 3.22.1.")
            print("ESP_ROM_ELF_DIR=" + t + "/rom/")
            print("PATH=" + t + "/bin:$PATH")
    '''))
    return idf


def test_missing_tools_are_installed_automatically(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tools = tmp_path / 'tools-root'
    idf = _fake_idf(tmp_path, tools)
    monkeypatch.setenv('IDF_TOOLS_PATH', str(tools))
    monkeypatch.delenv('VELXIO_AUTO_INSTALL_IDF', raising=False)
    logs: list[str] = []
    env = idf_discovery.idf_env_auto(str(idf), 'esp32s3', log=logs.append)
    assert env['ESP_ROM_ELF_DIR'].endswith('/rom/')
    assert env['PATH'].startswith(str(tools / 'bin'))
    assert '$PATH' not in env['PATH']
    assert 'esp32s3' in (tools / 'installed').read_text()
    assert (tools / 'installed-py').exists()
    assert any('installing ESP-IDF tools' in l for l in logs)


def test_auto_install_off_gives_a_clear_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tools = tmp_path / 'tools-root'
    idf = _fake_idf(tmp_path, tools)
    monkeypatch.setenv('IDF_TOOLS_PATH', str(tools))
    monkeypatch.setenv('VELXIO_AUTO_INSTALL_IDF', 'off')
    with pytest.raises(idf_discovery.IdfEnvError) as exc:
        idf_discovery.idf_env_auto(str(idf), 'esp32s3', log=lambda _m: None)
    assert 'install.sh' in str(exc.value) and not (tools / 'installed').exists()


def test_not_an_idf_tree_is_a_clear_error(tmp_path: Path) -> None:
    with pytest.raises(idf_discovery.IdfEnvError, match='not an ESP-IDF tree'):
        idf_discovery.idf_export_env(str(tmp_path))


def _git(*args: str, cwd: Path) -> None:
    subprocess.run(['git', *args], cwd=str(cwd), check=True, capture_output=True,
                   env={**os.environ, 'GIT_CONFIG_COUNT': '1', 'GIT_CONFIG_KEY_0': 'protocol.file.allow',
                        'GIT_CONFIG_VALUE_0': 'always', 'GIT_AUTHOR_NAME': 't', 'GIT_AUTHOR_EMAIL': 't@t',
                        'GIT_COMMITTER_NAME': 't', 'GIT_COMMITTER_EMAIL': 't@t'})


def test_uninitialised_submodules_are_updated_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    sub = tmp_path / 'sub'; sub.mkdir()
    _git('init', '-q', cwd=sub); (sub / 'f').write_text('x'); _git('add', '.', cwd=sub); _git('commit', '-qm', 'c', cwd=sub)
    up = tmp_path / 'up'; up.mkdir()
    _git('init', '-q', cwd=up); _git('submodule', 'add', '-q', str(sub), 'components/sub', cwd=up); _git('commit', '-qm', 'c', cwd=up)
    clone = tmp_path / 'idf'
    _git('clone', '-q', str(up), str(clone), cwd=tmp_path)           # no --recursive: submodule not initialised
    monkeypatch.setenv('GIT_CONFIG_COUNT', '1'); monkeypatch.setenv('GIT_CONFIG_KEY_0', 'protocol.file.allow')
    monkeypatch.setenv('GIT_CONFIG_VALUE_0', 'always')
    monkeypatch.delenv('VELXIO_IDF_SUBMODULES', raising=False)
    idf_discovery._SUBMODULES_DONE.clear()
    logs: list[str] = []
    assert idf_discovery.ensure_submodules(str(clone), log=logs.append) is True
    assert (clone / 'components' / 'sub' / 'f').exists()
    assert any('missing or out of date' in l for l in logs)
    idf_discovery._SUBMODULES_DONE.clear()
    assert idf_discovery.ensure_submodules(str(clone), log=logs.append) is False   # nothing left to do


def test_submodule_update_can_be_switched_off(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv('VELXIO_IDF_SUBMODULES', 'off')
    idf_discovery._SUBMODULES_DONE.clear()
    assert idf_discovery.ensure_submodules(str(tmp_path)) is False
