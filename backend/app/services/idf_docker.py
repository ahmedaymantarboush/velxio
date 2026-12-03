"""Optional Docker compile mode: build pure ESP-IDF projects inside the official
``espressif/idf`` image instead of a locally installed ESP-IDF.

OFF by default. The normal path (a local IDF tree) is untouched; this module
only takes over when ``VELXIO_IDF_DOCKER`` is truthy. It needs Docker
(Desktop on macOS/Windows) and downloads the image once (several GiB).

Environment:
  VELXIO_IDF_DOCKER        1/true/yes/on turns the mode on.
  VELXIO_IDF_DOCKER_IMAGE  image to run, default ``espressif/idf:v6.1``.
  VELXIO_DOCKER_BIN        docker executable, default ``docker``.

Platforms: Linux and macOS (Docker Desktop). Windows is not supported.
macOS: Docker Desktop can only bind-mount paths it shares (by default /Users,
/Volumes, /private, /tmp, /var/folders). The build root must be under one of
them, e.g. ~/.velxio/build; the default /var/lib/velxio-build is NOT shared,
so set VELXIO_BUILD_ROOT=$HOME/.velxio/build there. A refused mount is
reported with this hint (see mount_hint()).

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
    """The tag part of the image reference ('v6.1'), 'latest' when it has none
    (Docker's own default). Handy as a short label for logs."""
    ref = image().split('@', 1)[0]
    last = ref.rsplit('/', 1)[-1]
    return last.split(':', 1)[1] if ':' in last else 'latest'


def unsupported_platform() -> bool:
    return sys.platform.startswith('win')


UNSUPPORTED_MESSAGE = (
    'Docker compile mode (VELXIO_IDF_DOCKER) is not supported on Windows. '
    'Unset VELXIO_IDF_DOCKER and use a local ESP-IDF, or run Velxio on Linux/macOS.'
)

_MOUNT_ERRORS = ('mounts denied', 'is not shared from the host', 'invalid mount config',
                 'bind source path does not exist', 'not a valid mount')


def mount_hint(text: str) -> str:
    """A hint to append to a failed docker run whose output says the bind mount
    was refused; '' for any other failure."""
    low = (text or '').lower()
    if any(m in low for m in _MOUNT_ERRORS):
        return (
            '\n[velxio] Docker could not mount the build directory. On macOS, Docker '
            'Desktop only shares certain folders (Settings > Resources > File sharing): '
            'keep the build root under your home folder, e.g. '
            'VELXIO_BUILD_ROOT=$HOME/.velxio/build, not /var/lib/velxio-build.\n'
        )
    return ''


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


def wrap(cmd: list[str], project_dir: str | Path, cwd: str | Path,
         extra_mounts: list[str | Path] | tuple = (),
         pass_env: dict[str, str] | None = None) -> list[str]:
    """``cmd`` rewritten to run inside the image. Run it with host_env().

    extra_mounts: more host directories bound at the same path (the component
    cache). pass_env: variables the build needs inside the container."""
    proj = str(project_dir)
    out = [docker_bin(), 'run', '--rm']
    for m in (proj, *map(str, extra_mounts)):
        out += ['--mount', f'type=bind,src={m},dst={m}']
    out += ['-w', str(cwd), '-e', 'VELXIO_PURE_SKETCH=1', '-e', 'HOME=/tmp']
    for k, v in (pass_env or {}).items():
        out += ['-e', f'{k}={v}']
    # On Linux a container writes as root unless told otherwise, which would
    # leave root-owned files in the user's build dir. Docker Desktop maps
    # ownership itself, so only Linux needs --user.
    if sys.platform.startswith('linux') and hasattr(os, 'getuid'):
        out += ['--user', f'{os.getuid()}:{os.getgid()}']
    out.append(image())
    return out + list(cmd)
