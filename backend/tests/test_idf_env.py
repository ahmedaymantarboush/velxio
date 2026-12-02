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


def _fake_idf(tmp: Path, tools: Path, py_env_missing: bool = False) -> Path:
    """An IDF-shaped tree whose idf_tools.py needs `install` before `export` works."""
    idf = tmp / 'esp-idf-v5.9.0'
    (idf / 'tools').mkdir(parents=True)
    (idf / 'version.txt').write_text('v5.9.0\n')
    (idf / 'tools' / 'idf.py').write_text('')
    extra = ('    print("IDF_PYTHON_ENV_PATH=" + t + "/python_env/missing_env")\n' if py_env_missing else '')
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
    ''') + extra)
    return idf


def test_missing_tools_are_installed_once_the_user_agrees(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tools = tmp_path / 'tools-root'
    idf = _fake_idf(tmp_path, tools)
    monkeypatch.setenv('IDF_TOOLS_PATH', str(tools))
    monkeypatch.setenv('VELXIO_STATE_DIR', str(tmp_path / 'state'))
    monkeypatch.setenv('VELXIO_AUTO_INSTALL_IDF', '1')          # the user said yes (in .env here)
    logs: list[str] = []
    env = idf_discovery.idf_env_auto(str(idf), 'esp32s3', log=logs.append)
    assert env['ESP_ROM_ELF_DIR'].endswith('/rom/')
    assert env['PATH'].startswith(str(tools / 'bin'))
    assert '$PATH' not in env['PATH']
    assert 'esp32s3' in (tools / 'installed').read_text()
    assert (tools / 'installed-py').exists()
    assert any('installing ESP-IDF tools' in l for l in logs)


def test_missing_tools_without_consent_ask_and_download_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tools = tmp_path / 'tools-root'
    idf = _fake_idf(tmp_path, tools)
    monkeypatch.setenv('IDF_TOOLS_PATH', str(tools))
    monkeypatch.setenv('VELXIO_STATE_DIR', str(tmp_path / 'state'))   # no earlier answer recorded
    monkeypatch.delenv('VELXIO_AUTO_INSTALL_IDF', raising=False)      # and no .env answer
    with pytest.raises(idf_discovery.IdfConsentNeeded) as exc:
        idf_discovery.idf_env_auto(str(idf), 'esp32s3', log=lambda _m: None)
    msg = str(exc.value)
    assert 'Nothing was downloaded' in msg
    assert '/api/idf/consent' in msg and 'VELXIO_AUTO_INSTALL_IDF' in msg
    assert not (tools / 'installed').exists() and not (tools / 'installed-py').exists()


def test_install_consent_is_remembered(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tools = tmp_path / 'tools-root'
    idf = _fake_idf(tmp_path, tools)
    monkeypatch.setenv('IDF_TOOLS_PATH', str(tools))
    monkeypatch.setenv('VELXIO_STATE_DIR', str(tmp_path / 'state'))
    monkeypatch.delenv('VELXIO_AUTO_INSTALL_IDF', raising=False)
    idf_discovery.set_consent('install', str(idf), True)              # answered y at an earlier prompt
    assert idf_discovery.get_consent('install', str(idf)) is True
    env = idf_discovery.idf_env_auto(str(idf), 'esp32s3', log=lambda _m: None)
    assert env['ESP_ROM_ELF_DIR'].endswith('/rom/')
    assert (tools / 'installed').exists()
    # a "no" answer is remembered too, and is not re-asked silently
    idf_discovery.set_consent('install', str(idf), False)
    assert idf_discovery.get_consent('install', str(idf)) is False


def test_auto_install_refused_gives_a_clear_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tools = tmp_path / 'tools-root'
    idf = _fake_idf(tmp_path, tools)
    monkeypatch.setenv('IDF_TOOLS_PATH', str(tools))
    monkeypatch.setenv('VELXIO_STATE_DIR', str(tmp_path / 'state'))
    monkeypatch.setenv('VELXIO_AUTO_INSTALL_IDF', 'off')
    with pytest.raises(idf_discovery.IdfConsentNeeded) as exc:
        idf_discovery.idf_env_auto(str(idf), 'esp32s3', log=lambda _m: None)
    assert 'Nothing was downloaded' in str(exc.value) and not (tools / 'installed').exists()


def test_an_invalid_idf_path_is_rejected_and_nothing_changes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv('VELXIO_STATE_DIR', str(tmp_path / 'state'))
    ok, msg = idf_discovery.save_idf_path(str(tmp_path))
    assert not ok
    assert 'This is not an ESP-IDF' in msg and 'Nothing was changed' in msg
    assert 'idf_path' not in idf_discovery.load_state()
    ok, msg = idf_discovery.save_idf_path(str(tmp_path / 'does-not-exist'))
    assert not ok and 'This is not an ESP-IDF' in msg


def test_a_valid_idf_path_is_saved_and_used(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv('VELXIO_STATE_DIR', str(tmp_path / 'state'))
    idf = _fake_idf(tmp_path, tmp_path / 'tools-root')
    ok, msg = idf_discovery.save_idf_path(str(idf))
    assert ok and msg == ''
    assert idf_discovery.load_state()['idf_path'] == str(idf.resolve())


def test_setup_stops_clearly_on_an_invalid_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv('VELXIO_STATE_DIR', str(tmp_path / 'state'))
    monkeypatch.setattr(idf_discovery, 'best', lambda *a, **k: None)   # no IDF anywhere
    out: list[str] = []
    rc = idf_discovery.setup(interactive=True, ask=lambda _p: str(tmp_path), out=out.append)
    assert rc == 1
    assert any('This is not an ESP-IDF' in l for l in out)


def test_setup_without_a_terminal_downloads_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv('VELXIO_STATE_DIR', str(tmp_path / 'state'))
    monkeypatch.setattr(idf_discovery, 'best', lambda *a, **k: None)
    out: list[str] = []
    rc = idf_discovery.setup(interactive=False, out=out.append)
    assert rc == 0
    assert any('Nothing was downloaded' in l for l in out)
    assert idf_discovery.load_state() == {}


def test_not_an_idf_tree_is_a_clear_error(tmp_path: Path) -> None:
    with pytest.raises(idf_discovery.IdfEnvError, match='not an ESP-IDF tree'):
        idf_discovery.idf_export_env(str(tmp_path))


def _git(*args: str, cwd: Path) -> None:
    subprocess.run(['git', *args], cwd=str(cwd), check=True, capture_output=True,
                   env={**os.environ, 'GIT_CONFIG_COUNT': '1', 'GIT_CONFIG_KEY_0': 'protocol.file.allow',
                        'GIT_CONFIG_VALUE_0': 'always', 'GIT_AUTHOR_NAME': 't', 'GIT_AUTHOR_EMAIL': 't@t',
                        'GIT_COMMITTER_NAME': 't', 'GIT_COMMITTER_EMAIL': 't@t'})


def _idf_with_a_stale_submodule(tmp_path: Path) -> Path:
    sub = tmp_path / 'sub'; sub.mkdir()
    _git('init', '-q', cwd=sub); (sub / 'f').write_text('x'); _git('add', '.', cwd=sub); _git('commit', '-qm', 'c', cwd=sub)
    up = tmp_path / 'up'; up.mkdir()
    _git('init', '-q', cwd=up); _git('submodule', 'add', '-q', str(sub), 'components/sub', cwd=up); _git('commit', '-qm', 'c', cwd=up)
    clone = tmp_path / 'idf'
    _git('clone', '-q', str(up), str(clone), cwd=tmp_path)           # no --recursive: submodule not initialised
    return clone


def _allow_file_protocol(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv('GIT_CONFIG_COUNT', '1'); monkeypatch.setenv('GIT_CONFIG_KEY_0', 'protocol.file.allow')
    monkeypatch.setenv('GIT_CONFIG_VALUE_0', 'always')


def test_uninitialised_submodules_are_updated_once_the_user_agrees(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    clone = _idf_with_a_stale_submodule(tmp_path)
    _allow_file_protocol(monkeypatch)
    monkeypatch.setenv('VELXIO_STATE_DIR', str(tmp_path / 'state'))
    monkeypatch.setenv('VELXIO_IDF_SUBMODULES', '1')                   # the user said yes
    idf_discovery._SUBMODULES_DONE.clear()
    logs: list[str] = []
    assert idf_discovery.ensure_submodules(str(clone), log=logs.append) is True
    assert (clone / 'components' / 'sub' / 'f').exists()
    assert any('updating' in l for l in logs)
    idf_discovery._SUBMODULES_DONE.clear()
    assert idf_discovery.ensure_submodules(str(clone), log=logs.append) is False   # nothing left to do


def test_stale_submodules_without_consent_are_asked_about_not_updated(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    clone = _idf_with_a_stale_submodule(tmp_path)
    _allow_file_protocol(monkeypatch)
    monkeypatch.setenv('VELXIO_STATE_DIR', str(tmp_path / 'state'))
    monkeypatch.delenv('VELXIO_IDF_SUBMODULES', raising=False)
    idf_discovery._SUBMODULES_DONE.clear()
    logs: list[str] = []
    assert idf_discovery.ensure_submodules(str(clone), log=logs.append) is False
    assert not (clone / 'components' / 'sub' / 'f').exists()           # nothing was downloaded
    assert any('missing or out of date' in l and 'Nothing was downloaded' in l for l in logs)


def test_submodule_update_can_be_switched_off(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv('VELXIO_IDF_SUBMODULES', 'off')
    idf_discovery._SUBMODULES_DONE.clear()
    assert idf_discovery.ensure_submodules(str(tmp_path)) is False


# ── the IDF python env: pinned, present, never Velxio's own venv ─────────────
# The Mac failure behind these: cmake's configure called
# `/Users/.../velxio/.venv/bin/python -m idf_component_manager.prepare_components`
# because IDF's build.cmake defaults PYTHON to the bare name `python` and the
# backend's own venv answered from PATH.

def test_python_env_ok(tmp_path: Path) -> None:
    # No venv named: ok only when the PATH python has the component manager (see
    # tests/test_idf_python_env_probe.py); an empty PATH has none.
    assert idf_discovery.python_env_ok({'PATH': str(tmp_path / 'no-python-here')}) is False
    assert idf_discovery.python_env_ok({'IDF_PYTHON_ENV_PATH': str(tmp_path / 'nope')}) is False
    env_root = tmp_path / 'env'
    (env_root / 'bin').mkdir(parents=True)
    (env_root / 'bin' / 'python').write_text('')
    assert idf_discovery.python_env_ok({'IDF_PYTHON_ENV_PATH': str(env_root)}) is False  # no component manager
    (env_root / 'lib' / 'python3.12' / 'site-packages' / 'idf_component_manager').mkdir(parents=True)
    assert idf_discovery.python_env_ok({'IDF_PYTHON_ENV_PATH': str(env_root)}) is True


def test_a_missing_python_env_also_needs_consent(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tools = tmp_path / 'tools-root'
    idf = _fake_idf(tmp_path, tools, py_env_missing=True)
    monkeypatch.setenv('IDF_TOOLS_PATH', str(tools))
    monkeypatch.setenv('VELXIO_STATE_DIR', str(tmp_path / 'state'))
    monkeypatch.delenv('VELXIO_AUTO_INSTALL_IDF', raising=False)
    with pytest.raises(idf_discovery.IdfConsentNeeded) as exc:
        idf_discovery.idf_env_auto(str(idf), 'esp32s3', log=lambda _m: None)
    assert 'python environment' in str(exc.value) and 'Nothing was downloaded' in str(exc.value)
    assert not (tools / 'installed').exists()
    # a yes runs the install (which includes install-python-env)
    monkeypatch.setenv('VELXIO_AUTO_INSTALL_IDF', '1')
    idf_discovery.idf_env_auto(str(idf), 'esp32s3', log=lambda _m: None)
    assert (tools / 'installed').exists() and (tools / 'installed-py').exists()


def test_idf_first_path_orders_and_strips_venvs(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.services import espidf_compiler as ec
    monkeypatch.setenv('VIRTUAL_ENV', '/fake/venv')
    own_venv_bin = str(Path(sys.prefix) / 'bin')
    out = ec._idf_first_path(f'{own_venv_bin}:/fake/venv/bin:/usr/bin:/bin',
                             '/tools/bin:/tools/ninja', '/py/env')
    parts = out.split(os.pathsep)
    assert parts[0] == '/py/env/bin'                      # the IDF python env answers `python`
    assert parts[1:3] == ['/tools/bin', '/tools/ninja']   # then the derived tool dirs
    assert '/usr/bin' in parts and '/bin' in parts
    assert not any('fake' in p for p in parts)            # the activated venv is gone
    assert not any(p.startswith(os.path.realpath(sys.prefix)) for p in parts)  # ours too


def test_idf_env_python_helper(tmp_path: Path) -> None:
    from app.services import espidf_compiler as ec
    assert ec._idf_env_python({}) == ''
    root = tmp_path / 'env'
    (root / 'bin').mkdir(parents=True)
    assert ec._idf_env_python({'IDF_PYTHON_ENV_PATH': str(root)}) == ''
    (root / 'bin' / 'python').write_text('')
    assert ec._idf_env_python({'IDF_PYTHON_ENV_PATH': str(root)}) == str(root / 'bin' / 'python')


def test_a_broken_shared_component_cache_falls_back_to_a_velxio_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.services import espidf_compiler as ec
    monkeypatch.setenv('VELXIO_STATE_DIR', str(tmp_path / 'state'))
    monkeypatch.delenv('IDF_COMPONENT_CACHE_PATH', raising=False)
    locked = tmp_path / 'locked'
    locked.mkdir()
    locked.chmod(0o500)                                    # exists, not writable (root-owned shape)
    env = {'HOME': str(tmp_path), 'XDG_CACHE_HOME': str(locked)}
    ec._pin_component_cache(env)
    fallback = tmp_path / 'state' / 'component-cache'
    assert env.get('IDF_COMPONENT_CACHE_PATH') == str(fallback) and fallback.is_dir()
    ok = tmp_path / 'ok'
    ok.mkdir()
    env2 = {'HOME': str(tmp_path), 'XDG_CACHE_HOME': str(ok)}
    ec._pin_component_cache(env2)
    assert 'IDF_COMPONENT_CACHE_PATH' not in env2          # a healthy default cache is kept


def test_idf_version_falls_back_to_the_parent_dir_name(tmp_path: Path) -> None:
    # The EIM layout is ~/.espressif/v6.1/esp-idf: the plain `esp-idf` root has
    # no version of its own, the parent dir carries it.
    idf = tmp_path / 'v6.1' / 'esp-idf'
    idf.mkdir(parents=True)
    assert idf_discovery.idf_version(idf) == '6.1.0'
    assert idf_discovery.idf_major(idf) == 6


def test_eim_layout_v6_is_discovered(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for var in ('VELXIO_IDF_PATH', 'IDF_PATH', 'IDF5_PATH', 'IDF6_PATH'):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv('HOME', str(tmp_path))
    monkeypatch.setenv('VELXIO_STATE_DIR', str(tmp_path / 'state'))
    idf = tmp_path / '.espressif' / 'v6.1' / 'esp-idf'
    (idf / 'tools').mkdir(parents=True)
    (idf / 'tools' / 'idf.py').write_text('')
    (idf / 'tools' / 'idf_tools.py').write_text('')
    (tmp_path / '.espressif' / 'eim_idf.json').write_text(json.dumps({'idfInstalled': [{'path': str(idf)}]}))
    installs = idf_discovery.discover()
    mine = [i for i in installs if os.path.realpath(i.path) == os.path.realpath(str(idf))]
    assert mine, 'the EIM v6.1 tree was not discovered'
    assert mine[0].major == 6 and mine[0].version == '6.1.0'


def test_velxio_idf_path_wins_for_its_major(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.services import espidf_compiler as ec
    v5 = _fake_idf(tmp_path / 'a', tmp_path / 'tools-a')   # version.txt says v5.9.0
    monkeypatch.setenv('VELXIO_IDF_PATH', str(v5))
    for var in ('IDF_PATH', 'IDF5_PATH', 'IDF6_PATH'):
        monkeypatch.delenv(var, raising=False)
    assert os.path.realpath(ec.ESPIDFCompiler().idf5_path) == os.path.realpath(str(v5))
    v6 = tmp_path / 'esp-idf-v6.2'
    (v6 / 'tools').mkdir(parents=True)
    (v6 / 'version.txt').write_text('v6.2.0\n')
    (v6 / 'tools' / 'idf.py').write_text('')
    monkeypatch.setenv('VELXIO_IDF_PATH', str(v6))
    assert os.path.realpath(ec.ESPIDFCompiler().idf6_path) == os.path.realpath(str(v6))


def test_build_env_async_runs_off_the_event_loop(monkeypatch: pytest.MonkeyPatch) -> None:
    """A slow env build (a consented submodule update or tool install) must not
    freeze the event loop — while it ran, /health and the compile status polls
    timed out and the frontend showed a generic 'Network Error'."""
    import asyncio
    import time

    from app.services import espidf_compiler as ec
    c = ec.ESPIDFCompiler()
    lines: list[str] = []

    def slow_build_env(*_a, **k):
        (k.get('log') or (lambda _m: None))('[idf] updating 3 git submodule(s) (you allowed it)')
        time.sleep(0.4)
        return {'PATH': '/usr/bin'}

    monkeypatch.setattr(c, '_build_env', slow_build_env)
    ticks = 0

    async def main() -> dict:
        nonlocal ticks

        async def ticker() -> None:
            nonlocal ticks
            for _ in range(6):
                await asyncio.sleep(0.05)
                ticks += 1

        t = asyncio.ensure_future(ticker())
        env = await c._build_env_async('esp32s3', use_idf5=True, arduino_mode=False,
                                       pure_idf=True, progress_callback=lines.append)
        await t
        return env

    env = asyncio.run(main())
    assert env == {'PATH': '/usr/bin'}
    assert ticks == 6           # the loop stayed responsive through the 0.4 s env build
    assert any('submodule' in l for l in lines)   # the wait is visible in the build output


def test_unhandled_backend_errors_become_json_with_the_reason() -> None:
    """An unhandled 500 must carry the real reason so the compile console never
    shows the generic 'The server refused the compile request.' for our own bug."""
    import asyncio
    import json as _json
    from types import SimpleNamespace

    from app.main import _unhandled_exception_as_json
    req = SimpleNamespace(method='POST', url=SimpleNamespace(path='/api/compile/start'))
    resp = asyncio.run(_unhandled_exception_as_json(req, RuntimeError('kaput')))
    assert resp.status_code == 500
    body = _json.loads(resp.body)
    assert body['success'] is False
    assert 'kaput' in body['error'] and 'RuntimeError' in body['detail']


@pytest.mark.skipif(not REAL_IDFS, reason='no ESP-IDF tree on this machine')
def test_build_env_strips_an_ambient_venv_and_pins_the_idf_python(tmp_path: Path) -> None:
    """Clean shell, but with a DIFFERENT venv activated (the Mac failure shape):
    the build env must put the IDF python env first and keep the ambient venv out."""
    idf = next((p for p in REAL_IDFS if _installed(p)), None)
    if idf is None:
        pytest.skip('no ESP-IDF tree with installed tools')
    fake = tmp_path / 'other-venv'
    (fake / 'bin').mkdir(parents=True)
    (fake / 'bin' / 'python').write_text('')
    r = _clean_run('''
        import json, os
        from app.services.espidf_compiler import ESPIDFCompiler as EspIdfCompiler
        c = EspIdfCompiler()
        e = c._build_env('esp32s3', pure_idf=True)
        print(json.dumps({k: e.get(k) for k in ('IDF_PATH', 'IDF_PYTHON_ENV_PATH', 'VIRTUAL_ENV', 'PATH')}))
    ''', {'VELXIO_IDF_PATH': str(idf), 'VELXIO_IDF_SUBMODULES': 'off',
          'VIRTUAL_ENV': str(fake), 'PATH': str(fake / 'bin') + ':/usr/bin:/bin'})
    assert r.returncode == 0, r.stderr[-800:]
    e = json.loads(r.stdout.strip().splitlines()[-1])
    py_env = e['IDF_PYTHON_ENV_PATH']
    assert py_env and Path(py_env, 'bin', 'python').exists()
    assert e['PATH'].split(os.pathsep)[0] == str(Path(py_env) / 'bin')
    assert e['VIRTUAL_ENV'] == py_env
    assert str(fake) not in e['PATH']


# ── Per-tree tools root / python env pairing (multi-install boxes) ─────────
#
# Field report (Ahmed's Mac): run.sh exports best()'s environment, so the
# backend process carries the NEWEST tree's IDF_TOOLS_PATH and
# IDF_PYTHON_ENV_PATH. A pure-IDF build for the v5.5.6 tree then exported
# with IDF_TOOLS_PATH pointing at the v6.1 tools root, and idf_tools.py —
# which keeps an existing IDF_PYTHON_ENV_PATH unchanged — passed the v6
# interpreter through: the v5.5.6 build configured with
# -DPYTHON=.../python_env/idf6.2_py3.15_env. Per-tree records must beat the
# ambient variables, and a stale ambient python env must never survive an
# export for another tree.

def _eim_home(tmp_path: Path, pairs: list) -> Path:
    """A fake HOME whose EIM registry pairs each IDF tree with its tools root."""
    home = tmp_path / 'home'
    esp = home / '.espressif'
    esp.mkdir(parents=True)
    entries = [{'path': str(tree), 'idfToolsPath': str(tools)} for tree, tools in pairs]
    (esp / 'eim_idf.json').write_text(json.dumps({'idfInstalled': entries}), encoding='utf-8')
    return home


def _venv(tools: Path, name: str) -> Path:
    v = tools / 'python_env' / name
    (v / 'bin').mkdir(parents=True)
    (v / 'bin' / 'python').symlink_to(sys.executable)
    return v


def _fake_idf_passthrough_py_env(tmp_path: Path, version: str = 'v5.5.6') -> Path:
    """An IDF-shaped tree whose idf_tools.py mimics the real pass-through:
    an existing IDF_PYTHON_ENV_PATH is kept unchanged; unset, the name is
    derived under IDF_TOOLS_PATH for THIS tree."""
    idf = tmp_path / f'esp-idf-{version}'
    (idf / 'tools').mkdir(parents=True)
    (idf / 'version.txt').write_text(version + '\n')
    (idf / 'tools' / 'idf.py').write_text('')
    (idf / 'tools' / 'idf_tools.py').write_text(textwrap.dedent('''
        import os, sys
        if sys.argv[1] == "export":
            t = os.environ["IDF_TOOLS_PATH"]
            print("ESP_ROM_ELF_DIR=" + t + "/rom/")
            print("PATH=" + t + "/bin:$PATH")
            p = os.environ.get("IDF_PYTHON_ENV_PATH")
            if p:
                print("IDF_PYTHON_ENV_PATH=" + p)
            else:
                print("IDF_PYTHON_ENV_PATH=" + t + "/python_env/idf5.5_py3.15_env")
    '''))
    return idf


def test_tools_path_prefers_the_tree_record_over_ambient_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tree5, tools5 = tmp_path / 'esp-idf-v5.5.6', tmp_path / 'tools55'
    tree6, tools6 = tmp_path / 'esp-idf-v6.1', tmp_path / 'tools61'
    for d in (tree5, tools5, tree6, tools6):
        d.mkdir(parents=True)
    monkeypatch.setenv('HOME', str(_eim_home(tmp_path, [(tree5, tools5), (tree6, tools6)])))
    monkeypatch.setenv('IDF_TOOLS_PATH', str(tools6))   # ambient: the newest tree's tools
    assert idf_discovery._tools_path(tree5) == str(tools5)
    assert idf_discovery._tools_path(tree6) == str(tools6)


def test_tools_path_falls_back_to_ambient_env_without_a_record(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A plain git clone has no EIM/installer record: IDF_TOOLS_PATH stays the
    auto-install target, honoured even before it exists."""
    tree = tmp_path / 'esp-idf-v5.9.0'
    tree.mkdir()
    monkeypatch.setenv('HOME', str(tmp_path / 'home'))
    monkeypatch.setenv('IDF_TOOLS_PATH', str(tmp_path / 'not-created-yet'))
    assert idf_discovery._tools_path(tree) == str(tmp_path / 'not-created-yet')


def test_export_env_replaces_a_stale_ambient_python_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tools5, tools6 = tmp_path / 'tools55', tmp_path / 'tools61'
    tools5.mkdir(); tools6.mkdir()
    idf = _fake_idf_passthrough_py_env(tmp_path)
    venv5 = _venv(tools5, 'idf5.5_py3.10_env')
    venv6 = _venv(tools6, 'idf6.2_py3.15_env')
    monkeypatch.setenv('HOME', str(_eim_home(tmp_path, [(idf, tools5)])))
    monkeypatch.setenv('IDF_TOOLS_PATH', str(tools6))        # run.sh exported the v6 tree
    monkeypatch.setenv('IDF_PYTHON_ENV_PATH', str(venv6))    # ... and its python env
    env = idf_discovery.idf_export_env(str(idf))
    assert env['IDF_TOOLS_PATH'] == str(tools5)
    assert env['IDF_PYTHON_ENV_PATH'] == str(venv5)


def test_export_env_drops_ambient_python_env_when_the_tree_has_none(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """No venv for this tree yet: the ambient one is removed so idf_tools.py
    derives the name for THIS tree instead of passing the other tree's through."""
    tools5, tools6 = tmp_path / 'tools55', tmp_path / 'tools61'
    tools5.mkdir(); tools6.mkdir()
    idf = _fake_idf_passthrough_py_env(tmp_path)
    venv6 = _venv(tools6, 'idf6.2_py3.15_env')
    monkeypatch.setenv('HOME', str(_eim_home(tmp_path, [(idf, tools5)])))
    monkeypatch.setenv('IDF_TOOLS_PATH', str(tools6))
    monkeypatch.setenv('IDF_PYTHON_ENV_PATH', str(venv6))
    env = idf_discovery.idf_export_env(str(idf))
    assert env['IDF_PYTHON_ENV_PATH'] == str(tools5 / 'python_env' / 'idf5.5_py3.15_env')
