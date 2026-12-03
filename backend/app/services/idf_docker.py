"""Optional Docker compile mode: build pure ESP-IDF projects inside the official
``espressif/idf`` image instead of a locally installed ESP-IDF.

OFF by default. The normal path (a local IDF tree) is untouched; this module
only takes over when ``VELXIO_IDF_DOCKER`` is truthy. It needs Docker
(Desktop on macOS/Windows) and downloads the image once (several GiB).

Environment:
  VELXIO_IDF_DOCKER        1/true/yes/on turns the mode on.
  VELXIO_IDF_DOCKER_IMAGE  image to run, default ``espressif/idf:v6.1``.
  VELXIO_DOCKER_BIN        docker executable, default ``docker``.

The project directory is bind-mounted at the SAME absolute path inside the
container, so every absolute path in the cmake/ninja command line (and in a
warm build directory's CMakeCache) stays valid. The image's entrypoint
exports the IDF environment before the command runs.
"""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

DEFAULT_IMAGE = 'espressif/idf:v6.1'
_TRUE = {'1', 'true', 'yes', 'on'}


def enabled() -> bool:
    return os.environ.get('VELXIO_IDF_DOCKER', '').strip().lower() in _TRUE


def image() -> str:
    return os.environ.get('VELXIO_IDF_DOCKER_IMAGE', '').strip() or DEFAULT_IMAGE


def docker_bin() -> str:
    return os.environ.get('VELXIO_DOCKER_BIN', '').strip() or 'docker'


def docker_found() -> bool:
    return shutil.which(docker_bin()) is not None


def image_tag() -> str:
    """The tag part of the image reference ('v6.1'), '?' when it has none.
    Used as the toolchain label in the cache key and the build log."""
    ref = image().split('@', 1)[0]
    last = ref.rsplit('/', 1)[-1]
    return last.split(':', 1)[1] if ':' in last else 'latest'


def missing_message() -> str:
    return (
        f'Docker compile mode is on (VELXIO_IDF_DOCKER) but "{docker_bin()}" was not '
        f'found on PATH. Install Docker Desktop and start it, or unset VELXIO_IDF_DOCKER '
        f'to use a local ESP-IDF.'
    )


def host_env() -> dict[str, str]:
    """Environment for the docker CLI itself (not for the build inside it).
    The IDF variables of the host are deliberately absent: the image owns them."""
    keep = ('PATH', 'HOME', 'USER', 'DOCKER_HOST', 'DOCKER_CONFIG', 'DOCKER_CONTEXT',
            'SYSTEMROOT', 'TMPDIR', 'TEMP', 'TMP', 'USERPROFILE')
    env = {k: os.environ[k] for k in keep if k in os.environ}
    # Passed through to the container with -e (see wrap()).
    env['VELXIO_PURE_SKETCH'] = '1'
    return env


def wrap(cmd: list[str], project_dir: str | Path, cwd: str | Path) -> list[str]:
    """``cmd`` rewritten to run inside the image. Run it with host_env()."""
    proj = str(project_dir)
    out = [docker_bin(), 'run', '--rm', '-v', f'{proj}:{proj}', '-w', str(cwd),
           '-e', 'VELXIO_PURE_SKETCH=1', '-e', 'HOME=/tmp']
    # On Linux a container writes as root unless told otherwise, which would
    # leave root-owned files in the user's build dir. Docker Desktop maps
    # ownership itself, so only Linux needs --user.
    if sys.platform.startswith('linux') and hasattr(os, 'getuid'):
        out += ['--user', f'{os.getuid()}:{os.getgid()}']
    out.append(image())
    return out + list(cmd)
