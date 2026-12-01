"""Locate ESP-IDF installs on Linux, macOS and Windows.

One discovery path, two callers:

  * ``espidf_compiler`` — decides which IDF tree a compile builds against
    (``IDF_PATH`` / ``IDF5_PATH`` / ``IDF6_PATH`` in its environment).
  * ``run.sh`` / ``run.ps1`` — the one-command local runner asks this module
    where IDF lives so the backend it starts compiles with the same tree.

Before this module the knowledge was spread over ``EspIdfCompiler.__init__``
(a handful of hard-coded candidates), ``_discover_espressif_win`` (the
Windows installer's ``esp_idf.json``) and ``_build_env`` (tools root, python
venv, cross-compiler globs). All of it is here now, so adding a new IDF major
(v6) or a new install layout is a one-place change instead of four.

Order of precedence for the *preferred* install (highest first):

  1. ``VELXIO_IDF_MAJOR`` — ``6``, ``5``, ``4`` or ``auto`` (default). Pins the
     major version when several are installed.
  2. ``VELXIO_IDF_PATH`` — explicit path, wins over everything below it.
  3. ``IDF_PATH`` — the shell that sourced ``export.sh`` / ``export.ps1``.
  4. ``IDF6_PATH`` / ``IDF5_PATH`` — per-major overrides.
  5. The Espressif installer's ``esp_idf.json`` (``idfInstalled`` entries).
  6. Directory scan: ``~/esp/esp-idf*``, ``~/.espressif/frameworks/*``,
     ``/opt/esp-idf*``, ``/usr/share/esp-idf``, ``C:\\Espressif*\\frameworks\\
     esp-idf-v*``, ``C:\\esp\\esp-idf``, ``%USERPROFILE%\\esp\\esp-idf*``.

A candidate only counts when it looks like an IDF tree (``tools/idf.py`` or
``export.sh``). Its version comes from ``version.txt``, then ``git describe``,
then the directory name (``esp-idf-v5.3``); a tree with no readable version is
kept but ranked last within its group.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Optional

__all__ = [
    'IdfInstall',
    'discover',
    'best',
    'idf_version',
    'idf_major',
    'export_sh',
    'idf_export_env',
    'ensure_submodules',
    'idf_env_auto',
    'install_tools',
    'IdfEnvError',
    'main',
]

_IS_WIN = os.name == 'nt'

# Environment variables that name an IDF tree explicitly, in precedence order.
_PATH_ENV_VARS = ('VELXIO_IDF_PATH', 'IDF_PATH', 'IDF6_PATH', 'IDF5_PATH')

# Major preference: 'auto' (default) means "newest installed, v5+ preferred".
_MAJOR_ENV = 'VELXIO_IDF_MAJOR'


@dataclass
class IdfInstall:
    """One ESP-IDF tree found on this machine."""

    path: str
    version: Optional[str] = None
    major: Optional[int] = None
    source: str = ''
    tools_path: Optional[str] = None
    python_env: Optional[str] = None
    has_export: bool = False
    extra: dict = field(default_factory=dict)

    @property
    def label(self) -> str:
        ver = self.version or 'unknown'
        return f'ESP-IDF {ver} at {self.path}'

    def as_dict(self) -> dict:
        return {
            'path': self.path,
            'version': self.version,
            'major': self.major,
            'source': self.source,
            'tools_path': self.tools_path,
            'python_env': self.python_env,
            'has_export': self.has_export,
            **self.extra,
        }


# ── Version parsing ─────────────────────────────────────────────────────────

_VER_RE = re.compile(r'v?(\d+)\.(\d+)(?:\.(\d+))?')


def _parse_version(text: str) -> Optional[tuple[int, int, int]]:
    m = _VER_RE.search(text or '')
    if not m:
        return None
    return (int(m.group(1)), int(m.group(2)), int(m.group(3) or 0))


def idf_version(root: str | os.PathLike) -> Optional[str]:
    """Version string of an IDF tree (``5.5.4`` / ``6.0.0``), or None."""
    root = Path(root)

    # 1. version.txt — written by the installer and by `idf.py` releases.
    for name in ('version.txt', 'tools/version.txt'):
        f = root / name
        try:
            if f.is_file():
                text = f.read_text(encoding='utf-8', errors='ignore').strip()
                parsed = _parse_version(text)
                if parsed:
                    return f'{parsed[0]}.{parsed[1]}.{parsed[2]}'
        except OSError:
            pass

    # 2. git describe on a source checkout (shallow clones often lack tags,
    #    in which case this quietly fails and we fall through).
    git_dir = root / '.git'
    if git_dir.exists():
        try:
            out = subprocess.run(
                ['git', '-C', str(root), 'describe', '--tags', '--always'],
                capture_output=True, text=True, timeout=5,
                env={**os.environ, 'GIT_TERMINAL_PROMPT': '0'},
            )
            parsed = _parse_version(out.stdout or '')
            if parsed and out.returncode == 0:
                return f'{parsed[0]}.{parsed[1]}.{parsed[2]}'
        except (OSError, subprocess.SubprocessError):
            pass

    # 3. The directory name — `esp-idf-v5.3.6`, `esp-idf-6.0`, `esp-idf`.
    parsed = _parse_version(root.name)
    if parsed:
        return f'{parsed[0]}.{parsed[1]}.{parsed[2]}'
    return None


def idf_major(root: str | os.PathLike) -> Optional[int]:
    """Major version (5, 6, …) of an IDF tree, or None when unknown."""
    ver = idf_version(root)
    if not ver:
        return None
    try:
        return int(ver.split('.', 1)[0])
    except (TypeError, ValueError):
        return None


# ── Candidate enumeration ───────────────────────────────────────────────────

def _looks_like_idf(path: Path) -> bool:
    return (path / 'tools' / 'idf.py').is_file() or (path / 'export.sh').is_file() \
        or (path / 'export.ps1').is_file()


def _home() -> Path:
    return Path(os.path.expanduser('~'))


def _glob_dirs(patterns: Iterable[str]) -> list[Path]:
    """Expand glob patterns defensively (bad patterns never raise)."""
    out: list[Path] = []
    for pattern in patterns:
        try:
            out.extend(sorted(Path().glob(pattern) if not pattern.startswith('/')
                              else Path('/').glob(pattern.lstrip('/'))))
        except (OSError, ValueError, NotImplementedError):
            continue
    return out


def _scan_candidates() -> list[tuple[Path, str]]:
    """(path, source) pairs for every plausible install location."""
    found: list[tuple[Path, str]] = []
    home = _home()

    # Explicit environment variables first, in precedence order.
    for var in _PATH_ENV_VARS:
        value = os.environ.get(var)
        if value:
            found.append((Path(value).expanduser(), f'env:{var}'))

    # The ESP-IDF Installation Manager (EIM) records installs in eim_idf.json.
    for entry in _eim_installs():
        if entry.get('path'):
            found.append((Path(entry['path']), 'eim_idf.json'))

    # The Espressif installer records every install in esp_idf.json.
    for root in _espressif_roots():
        cfg = root / 'esp_idf.json'
        if not cfg.is_file():
            continue
        try:
            data = json.loads(cfg.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            continue
        for name, info in (data.get('idfInstalled') or {}).items():
            path = info.get('path')
            if path:
                found.append((Path(path), f'esp_idf.json:{name}'))

    # Common checkout locations, Linux / macOS.
    for pattern in (
        str(home / 'esp' / 'esp-idf'),
        str(home / 'esp' / 'esp-idf-*'),
        str(home / 'esp-idf'),
        str(home / 'esp-idf-*'),
        str(home / '.espressif' / 'frameworks' / 'esp-idf-*'),
        str(home / '.espressif' / 'v*' / 'esp-idf'),       # ESP-IDF Installation Manager (EIM)
        '/opt/esp-idf',
        '/opt/esp-idf-*',
        '/usr/share/esp-idf',
        '/usr/local/esp-idf',
        '/usr/local/esp-idf-*',
    ):
        for p in _glob_dirs([pattern]):
            found.append((p, 'scan'))

    # Windows: the offline installer's framework dir, plus plain checkouts.
    if True:  # patterns are harmless on other OSes
        userprofile = Path(os.environ.get('USERPROFILE', str(home)))
        for base in (Path(r'C:\Espressif'), Path(r'C:\Espressif5.5'),
                     Path(r'C:\Espressif6.0'), Path(r'C:\esp'),
                     userprofile / 'esp', userprofile / '.espressif'):
            if not base.is_dir():
                continue
            for pattern in ('frameworks/esp-idf-*', 'frameworks/esp-idf',
                            'esp-idf', 'esp-idf-*', 'frameworks/*'):
                try:
                    for p in sorted(base.glob(pattern)):
                        if p.is_dir():
                            found.append((p, 'scan:win'))
                except (OSError, ValueError):
                    continue

    return found


def _eim_installs() -> list[dict]:
    """Entries of ``~/.espressif/eim_idf.json`` (EIM): path, idfToolsPath, python."""
    cfg = _home() / '.espressif' / 'eim_idf.json'
    try:
        data = json.loads(cfg.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return []
    items = data.get('idfInstalled') if isinstance(data, dict) else None
    return [i for i in (items or []) if isinstance(i, dict)]


def _espressif_roots() -> list[Path]:
    """Directories that may hold ``esp_idf.json``."""
    home = _home()
    roots = [
        Path(os.environ.get('IDF_TOOLS_PATH', '')) if os.environ.get('IDF_TOOLS_PATH') else None,
        home / '.espressif',
        Path(r'C:\Espressif'),
        Path(r'C:\Espressif5.5'),
        Path(r'C:\Espressif6.0'),
    ]
    # <install>/frameworks/esp-idf-vX → <install> is two levels up from IDF_PATH
    for var in _PATH_ENV_VARS:
        value = os.environ.get(var)
        if value:
            roots.append(Path(value).expanduser().parent.parent)
    seen: set[str] = set()
    out: list[Path] = []
    for r in roots:
        if not r:
            continue
        key = str(r)
        if key in seen:
            continue
        seen.add(key)
        if r.is_dir():
            out.append(r)
    return out


# ── Tools root / python env ─────────────────────────────────────────────────

def _tools_path(root: Path) -> Optional[str]:
    """The IDF_TOOLS_PATH that belongs to this tree (toolchains live here)."""
    env = os.environ.get('IDF_TOOLS_PATH')
    if env:
        # Honoured even before it exists: the first auto-install creates it there.
        return str(Path(env).expanduser())

    # EIM records the tools dir of each install.
    for entry in _eim_installs():
        try:
            if entry.get('path') and os.path.realpath(entry['path']) == os.path.realpath(str(root)):
                tools = entry.get('idfToolsPath')
                if tools and Path(tools).is_dir():
                    return str(Path(tools))
        except OSError:
            pass

    # Installer layout: <root>/frameworks/esp-idf-vX with esp_idf.json above.
    for base in (root.parent.parent, root.parent):
        cfg = base / 'esp_idf.json'
        if cfg.is_file():
            try:
                data = json.loads(cfg.read_text(encoding='utf-8'))
                tools = data.get('idfToolsPath')
                if tools and Path(tools).is_dir():
                    return str(Path(tools))
            except (OSError, ValueError):
                pass

    for candidate in (root / '.espressif', _home() / '.espressif'):
        if candidate.is_dir():
            return str(candidate)
    return None


def _python_env(tools_path: Optional[str], major: Optional[int]) -> Optional[str]:
    """The python venv IDF's cmake expects for this tree.

    IDF names them ``python_env/idf<major>.<minor>_py3.<x>_env``. Several can
    coexist (one per IDF major), so match on the major and take the newest.
    """
    if not tools_path:
        return None
    env_root = Path(tools_path) / 'python_env'
    if not env_root.is_dir():
        return None
    pattern = f'idf{major}.*_env' if major else 'idf*_env'
    candidates = sorted(env_root.glob(pattern), reverse=True)
    for venv in candidates:
        exe = venv / ('Scripts' if _IS_WIN else 'bin') / ('python.exe' if _IS_WIN else 'python')
        if exe.exists():
            return str(venv)
    return None


# ── Public API ──────────────────────────────────────────────────────────────

def discover() -> list[IdfInstall]:
    """Every ESP-IDF tree on this machine, newest major/version first."""
    installs: dict[str, IdfInstall] = {}
    for path, source in _scan_candidates():
        try:
            resolved = path.expanduser()
            if not resolved.is_dir() or not _looks_like_idf(resolved):
                continue
            key = os.path.normcase(os.path.realpath(resolved))
        except OSError:
            continue
        if key in installs:
            # Keep the highest-precedence source label, but never lose an
            # install because it was found twice.
            continue
        version = idf_version(resolved)
        major = int(version.split('.', 1)[0]) if version else None
        tools = _tools_path(resolved)
        installs[key] = IdfInstall(
            path=str(resolved),
            version=version,
            major=major,
            source=source,
            tools_path=tools,
            python_env=_python_env(tools, major),
            has_export=(resolved / 'export.sh').is_file()
            or (resolved / 'export.ps1').is_file(),
        )

    ordered = list(installs.values())
    ordered.sort(
        key=lambda i: (i.major or 0, _parse_version(i.version or '') or (0, 0, 0)),
        reverse=True,
    )
    return ordered


def _major_preference() -> Optional[int]:
    raw = (os.environ.get(_MAJOR_ENV) or '').strip().lower()
    if not raw or raw in ('auto', 'any', 'latest'):
        return None
    m = re.match(r'^v?(\d+)', raw)
    return int(m.group(1)) if m else None


def best(prefer_major: Optional[int] = None) -> Optional[IdfInstall]:
    """The install a build should use.

    ``prefer_major`` (or ``VELXIO_IDF_MAJOR``) pins a major version. Without
    one, the newest installed major wins; v4 is only returned when nothing
    newer exists, because every ESP32-family target except the legacy 4.4
    path builds on v5+.
    """
    installs = discover()
    if not installs:
        return None

    pinned = prefer_major if prefer_major is not None else _major_preference()
    if pinned is not None:
        for inst in installs:  # already sorted newest-first
            if inst.major == pinned:
                return inst
        return None

    for inst in installs:
        if inst.major and inst.major >= 5:
            return inst
    return installs[0]


def best_by_major(major: int) -> Optional[IdfInstall]:
    """Newest install of one major version, or None."""
    for inst in discover():
        if inst.major == major:
            return inst
    return None


# ── CLI used by run.sh / run.ps1 ────────────────────────────────────────────

_TOOLCHAIN_DIR_RE = re.compile(
    r'[\\/]tools[\\/](xtensa-esp(?:32|32s2|32s3)?-elf|xtensa-esp-elf|riscv32-esp-elf)[\\/]')


def _idf_tools_export(inst: IdfInstall) -> list[str]:
    """PATH entries the IDF itself wants for THIS tree, via ``idf_tools.py export``.

    Each IDF release pins exact toolchain versions (v5.x: esp-14.x, v6.1: esp-16.x);
    globbing the tools dir picks up every installed version and cmake then rejects the
    wrong one ("Tool doesn't match supported version"). Empty list when the tool fails
    (tools for this IDF not installed yet), so the caller can fall back.
    """
    script = Path(inst.path) / 'tools' / 'idf_tools.py'
    if not script.is_file():
        return []
    py = sys.executable
    if inst.python_env:
        cand = Path(inst.python_env) / ('Scripts' if _IS_WIN else 'bin') / ('python.exe' if _IS_WIN else 'python')
        if cand.exists():
            py = str(cand)
    env = {**os.environ, 'IDF_PATH': inst.path}
    if inst.tools_path:
        env['IDF_TOOLS_PATH'] = inst.tools_path
    env.pop('MSYSTEM', None)
    try:
        out = subprocess.run([py, str(script), 'export', '--format', 'key-value'],
                             capture_output=True, text=True, timeout=60, env=env)
    except (OSError, subprocess.SubprocessError):
        return []
    if out.returncode != 0:
        return []
    for line in out.stdout.splitlines():
        if line.startswith('PATH='):
            parts = line[len('PATH='):].split(os.pathsep)
            return [x for x in parts if x and x not in ('$PATH', '%PATH%')]
    return []


class IdfEnvError(RuntimeError):
    """The IDF environment could not be derived (tools not installed, bad tree)."""


def _install_for(idf_path: str) -> IdfInstall:
    root = Path(idf_path)
    version = idf_version(root)
    major = int(version.split('.', 1)[0]) if version else None
    tools = _tools_path(root)
    return IdfInstall(path=str(root), version=version, major=major, source='explicit',
                      tools_path=tools, python_env=_python_env(tools, major),
                      has_export=(root / 'export.sh').is_file())


def idf_export_env(inst: 'IdfInstall | str', timeout: int = 90) -> dict[str, str]:
    """The environment ``export.sh`` would set for one IDF tree, derived fresh.

    Runs ``idf_tools.py export --format key-value`` with the tree's own python and
    tools root, so a build never depends on a shell having sourced ``export.sh``:
    returns ``PATH`` (the tool dirs plus ``$PATH`` already expanded), ``IDF_PATH``,
    ``IDF_TOOLS_PATH``, ``IDF_PYTHON_ENV_PATH``, ``ESP_ROM_ELF_DIR``,
    ``OPENOCD_SCRIPTS``, ``ESP_IDF_VERSION``. Nothing is cached.

    Raises ``IdfEnvError`` with the fix (run install.sh) when tools are missing.
    """
    if isinstance(inst, str):
        inst = _install_for(inst)
    script = Path(inst.path) / 'tools' / 'idf_tools.py'
    if not script.is_file():
        raise IdfEnvError(f'{inst.path} is not an ESP-IDF tree (tools/idf_tools.py is missing). '
                          'Check VELXIO_IDF_PATH.')
    py = sys.executable
    if inst.python_env:
        cand = Path(inst.python_env) / ('Scripts' if _IS_WIN else 'bin') / ('python.exe' if _IS_WIN else 'python')
        if cand.exists():
            py = str(cand)
    env = {**os.environ, 'IDF_PATH': inst.path}
    if inst.tools_path:
        env['IDF_TOOLS_PATH'] = inst.tools_path
    env.pop('MSYSTEM', None)
    install_cmd = f'cd {inst.path} && ./install.sh esp32,esp32s3'
    try:
        out = subprocess.run([py, str(script), 'export', '--format', 'key-value'],
                             capture_output=True, text=True, timeout=timeout, env=env)
    except (OSError, subprocess.SubprocessError) as exc:
        raise IdfEnvError(f'Could not run idf_tools.py for {inst.path}: {exc}. Run: {install_cmd}') from exc
    result: dict[str, str] = {}
    for line in out.stdout.splitlines():
        if '=' in line and not line.startswith(('Using', 'However', 'WARNING', 'ERROR')):
            k, _, v = line.partition('=')
            if k.isidentifier():
                result[k] = v
    if out.returncode != 0 or 'PATH' not in result:
        errs = [l for l in (out.stderr + '\n' + out.stdout).splitlines() if l.startswith('ERROR')]
        detail = '; '.join(e.replace('ERROR: ', '') for e in errs[:2]) or (out.stderr or 'no output').strip()[:200]
        raise IdfEnvError(f'ESP-IDF tools for {inst.path} are not installed ({detail}). Run: {install_cmd}')
    parts = [x for x in result['PATH'].split(os.pathsep) if x and x not in ('$PATH', '%PATH%')]
    result['PATH'] = os.pathsep.join(parts)
    result['IDF_PATH'] = inst.path
    if inst.tools_path:
        result.setdefault('IDF_TOOLS_PATH', inst.tools_path)
    result.pop('IDF_DEACTIVATE_FILE_PATH', None)
    return result


_INSTALL_LOCK = threading.Lock()
_DEFAULT_TARGETS = ('esp32', 'esp32s3', 'esp32c3')


def auto_install_enabled() -> bool:
    return (os.environ.get('VELXIO_AUTO_INSTALL_IDF') or 'on').strip().lower() not in ('off', '0', 'no', 'false')


def install_tools(inst: 'IdfInstall | str', targets=(), log=print, timeout: int = 3600) -> None:
    """Do what ``install.sh <targets>`` does: install the pinned tools and the python venv.

    Raises ``IdfEnvError`` when a step fails (offline, disk full).
    """
    if isinstance(inst, str):
        inst = _install_for(inst)
    script = Path(inst.path) / 'tools' / 'idf_tools.py'
    tg = ','.join(dict.fromkeys([*_DEFAULT_TARGETS, *[t for t in targets if t]]))
    env = {**os.environ, 'IDF_PATH': inst.path}
    if inst.tools_path:
        env['IDF_TOOLS_PATH'] = inst.tools_path
    else:
        env.setdefault('IDF_TOOLS_PATH', str(_home() / '.espressif'))
    env.pop('MSYSTEM', None)
    steps = [
        ('tools', [sys.executable, str(script), 'install', '--targets', tg]),
        ('python env', [sys.executable, str(script), 'install-python-env']),
    ]
    for label, cmd in steps:
        log(f'[idf] installing ESP-IDF {label} for {inst.path} (targets {tg}); first run only, may download a few hundred MB')
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env)
        except (OSError, subprocess.SubprocessError) as exc:
            raise IdfEnvError(f'ESP-IDF {label} install failed for {inst.path}: {exc}') from exc
        if r.returncode != 0:
            tail = ((r.stderr or '') + (r.stdout or '')).strip()[-300:]
            raise IdfEnvError(f'ESP-IDF {label} install failed for {inst.path} (exit {r.returncode}): {tail}')
    log(f'[idf] ESP-IDF tools installed for {inst.path}')


def idf_env_auto(idf_path: str, target: str = '', log=print) -> dict[str, str]:
    """``idf_export_env`` that installs whatever is missing first (default on).

    Order: derive the env; when the tools are not installed, run the install for the build
    target (``VELXIO_AUTO_INSTALL_IDF=off`` turns that into the clear error instead);
    update git submodules; derive again. One install at a time per process.
    """
    try:
        return idf_export_env(idf_path)
    except IdfEnvError as first:
        if not auto_install_enabled():
            raise IdfEnvError(f'{first} (auto-install is off: VELXIO_AUTO_INSTALL_IDF)') from first
        with _INSTALL_LOCK:
            try:
                return idf_export_env(idf_path)      # another build installed it meanwhile
            except IdfEnvError:
                pass
            install_tools(idf_path, (target,), log=log)
            return idf_export_env(idf_path)


_SUBMODULES_DONE: set[str] = set()


def ensure_submodules(idf_path: str, log=print) -> bool:
    """Initialise / update IDF's git submodules when they are missing or out of date.

    IDF's cmake warns "Git submodule ... out of date" and some components then fail
    to build. ``git submodule status`` marks such entries with ``-`` (not
    initialised) or ``+`` (different commit). On those it runs
    ``git submodule update --init --recursive`` once per process, logging what it does.
    Never fatal: a failed update (offline) is logged and the build goes on.
    Disable with ``VELXIO_IDF_SUBMODULES=off``. Returns True when it ran an update.
    """
    if (os.environ.get('VELXIO_IDF_SUBMODULES') or 'auto').strip().lower() in ('off', '0', 'no', 'false'):
        return False
    key = os.path.realpath(idf_path)
    if key in _SUBMODULES_DONE or not (Path(idf_path) / '.git').exists():
        return False
    _SUBMODULES_DONE.add(key)
    genv = {**os.environ, 'GIT_TERMINAL_PROMPT': '0'}
    try:
        st = subprocess.run(['git', '-C', idf_path, 'submodule', 'status'],
                            capture_output=True, text=True, timeout=30, env=genv)
    except (OSError, subprocess.SubprocessError):
        return False
    stale = [l for l in st.stdout.splitlines() if l[:1] in ('-', '+')]
    if st.returncode != 0 or not stale:
        return False
    log(f'[idf] {len(stale)} git submodule(s) of {idf_path} are missing or out of date; '
        'running git submodule update --init --recursive (one time, may download)')
    try:
        up = subprocess.run(['git', '-C', idf_path, 'submodule', 'update', '--init', '--recursive'],
                            capture_output=True, text=True, timeout=1800, env=genv)
    except (OSError, subprocess.SubprocessError) as exc:
        log(f'[idf] submodule update failed ({exc}); continuing. Run it by hand in {idf_path}')
        return False
    if up.returncode != 0:
        log(f'[idf] submodule update failed: {(up.stderr or "").strip()[-200:]}; continuing')
        return False
    log('[idf] submodules updated')
    return True


_RISCV_TARGETS = ('esp32c2', 'esp32c3', 'esp32c5', 'esp32c6', 'esp32h2', 'esp32p4')


def _recommended_version(idf_path: str, tool_name: str) -> Optional[str]:
    try:
        data = json.loads((Path(idf_path) / 'tools' / 'tools.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None
    for tool in data.get('tools', []):
        if tool.get('name') != tool_name:
            continue
        for v in tool.get('versions', []):
            if v.get('status') == 'recommended' and v.get('name'):
                return str(v['name'])
    return None


def missing_toolchain(idf_path: str, tools_path: Optional[str], idf_target: str) -> Optional[str]:
    """A short message when the compiler this IDF tree pins is not installed, else None.

    Each IDF release pins one toolchain version in tools/tools.json (v5.x esp-14.x, v6.1
    esp-16.x). Another installed version cannot stand in for it: cmake rejects it.
    """
    if not idf_path or not tools_path:
        return None
    names = ('riscv32-esp-elf',) if idf_target in _RISCV_TARGETS else (
        'xtensa-esp-elf', 'xtensa-esp32s3-elf' if idf_target == 'esp32s3' else 'xtensa-esp32-elf')
    for name in names:
        ver = _recommended_version(idf_path, name)
        if not ver:
            continue
        if (Path(tools_path) / 'tools' / name / ver).is_dir():
            return None
        label = Path(idf_path).name if Path(idf_path).name != 'esp-idf' else Path(idf_path).parent.name
        return (f'ESP-IDF {label} needs toolchain {ver} ({name}) which is not installed in '
                f'{tools_path}. Run: cd {idf_path} && ./install.sh {idf_target}')
    return None


def _path_entries(inst: IdfInstall) -> list[str]:
    """Directories to prepend to PATH so cmake finds the cross-compilers."""
    out: list[str] = _idf_tools_export(inst)
    tools = inst.tools_path
    if tools and not out:
        # Fallback: no idf_tools export. Take only the NEWEST installed version of each tool
        # (never all of them: an older toolchain first on PATH breaks the version check).
        t = Path(tools)
        for pattern in (
            'tools/xtensa-esp-elf/*/xtensa-esp-elf/bin',
            'tools/xtensa-esp32-elf/*/xtensa-esp32-elf/bin',
            'tools/xtensa-esp32s3-elf/*/xtensa-esp32s3-elf/bin',
            'tools/riscv32-esp-elf/*/riscv32-esp-elf/bin',
            'tools/cmake/*/bin',
            'tools/ninja/*',
            'tools/ccache/*',
        ):
            try:
                hits = [str(p) for p in sorted(t.glob(pattern)) if p.is_dir()]
            except (OSError, ValueError):
                continue
            # Only the version this IDF pins; any other version fails cmake's check.
            tool = pattern.split('/')[1]
            want = _recommended_version(inst.path, tool)
            if want:
                hits = [h for h in hits if f'/{tool}/{want}/' in h.replace('\\', '/')]
            if hits:
                out.append(hits[-1])
    if inst.python_env:
        out.insert(0, str(Path(inst.python_env) / ('Scripts' if _IS_WIN else 'bin')))
    return out


def clean_path(entries: list[str]) -> str:
    """The ambient PATH minus any other ESP toolchain dir and minus our own entries."""
    keep = [p for p in os.environ.get('PATH', '').split(os.pathsep)
            if p and not _TOOLCHAIN_DIR_RE.search(p) and p not in entries]
    return os.pathsep.join(keep)


def export_sh(inst: Optional[IdfInstall]) -> str:
    """Shell ``export`` lines run.sh evals. Empty when nothing was found."""
    if inst is None:
        return ''
    lines = []
    try:
        full = idf_export_env(inst)
    except IdfEnvError as exc:
        print(f'[velxio] {exc}', file=sys.stderr)
        full = None
    if full:
        # Same variables export.sh sets (ESP_ROM_ELF_DIR, OPENOCD_SCRIPTS, tool PATH, ...).
        for k, v in full.items():
            if k != 'PATH':
                lines.append(f'export {k}={_sh(v)}')
        lines.append(f'export PATH={_sh(os.pathsep.join([e for e in [full["PATH"], clean_path(full["PATH"].split(os.pathsep))] if e]))}')
        return '\n'.join(lines)
    if inst.path:
        lines.append(f'export IDF_PATH={_sh(inst.path)}')
    if inst.tools_path:
        lines.append(f'export IDF_TOOLS_PATH={_sh(inst.tools_path)}')
    if inst.python_env:
        lines.append(f'export IDF_PYTHON_ENV_PATH={_sh(inst.python_env)}')
    entries = _path_entries(inst)
    if entries:
        joined = os.pathsep.join([e for e in entries + [clean_path(entries)] if e])
        lines.append(f'export PATH={_sh(joined)}')
    return '\n'.join(lines)


def _sh(value: str) -> str:
    return "'" + value.replace("'", "'\\''") + "'"


def main(argv: Optional[list[str]] = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    as_json = '--json' in argv
    shell = '--export-sh' in argv
    want_major = None
    for arg in argv:
        m = re.match(r'^--major[= ]?(\d+)$', arg)
        if m:
            want_major = int(m.group(1))

    installs = discover()
    chosen = best(want_major)

    if '--check-toolchain' in argv:
        # Prints one message per missing pinned toolchain (empty = all present).
        if chosen:
            for tgt in ('esp32s3', 'esp32c3'):
                msg = missing_toolchain(chosen.path, chosen.tools_path, tgt)
                if msg:
                    print(msg)
        return 0

    if shell:
        text = export_sh(chosen)
        if text:
            print(text)
        return 0 if chosen else 1

    if as_json:
        print(json.dumps({
            'selected': chosen.as_dict() if chosen else None,
            'installs': [i.as_dict() for i in installs],
        }, indent=2))
        return 0 if chosen else 1

    if not installs:
        print('No ESP-IDF install found. Set IDF_PATH, VELXIO_IDF_PATH or '
              f'{_MAJOR_ENV} in .env, or install ESP-IDF (v5.x or v6.x).')
        return 1
    for inst in installs:
        mark = '*' if chosen and inst.path == chosen.path else ' '
        print(f'{mark} {inst.label}  (tools: {inst.tools_path or "?"})')
    return 0


if __name__ == '__main__':  # pragma: no cover - CLI
    raise SystemExit(main())
