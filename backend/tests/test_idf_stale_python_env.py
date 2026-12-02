"""Ambient IDF_PYTHON_ENV_PATH from another IDF (idf5.5_py3.15_env) must not leak into a 6.1 tree."""
import os
import stat
import sys
from pathlib import Path

import pytest

from app.services import idf_discovery as d


def _tree(tmp: Path, stale: str) -> tuple[Path, Path]:
    root = tmp / "v6.1" / "esp-idf"
    (root / "tools" / "cmake").mkdir(parents=True)
    (root / "tools" / "cmake" / "version.cmake").write_text("set(IDF_VERSION_MAJOR 6)\nset(IDF_VERSION_MINOR 1)\n")
    (root / "version.txt").write_text("v6.1.0")
    tools = tmp / "tools"
    venv = tools / "python_env" / "idf6.1_py3.14_env"
    (venv / "bin").mkdir(parents=True)
    py = venv / "bin" / "python"
    py.write_text("#!/bin/sh\nexit 0\n")
    py.chmod(py.stat().st_mode | stat.S_IEXEC)
    (tools / "python_env" / "idf6.2_py3.15_env" / "bin").mkdir(parents=True)
    # a fake idf_tools.py (run with the venv's fake python => run it via sh): echo a stale venv
    script = root / "tools" / "idf_tools.py"
    script.write_text("")
    return root, tools


@pytest.mark.skipif(sys.platform == "win32", reason="sh stub interpreter")
def test_stale_ambient_env_does_not_override_trees_own(tmp_path: Path, monkeypatch) -> None:
    root, tools = _tree(tmp_path, "")
    stale = str(tools / "python_env" / "idf5.5_py3.15_env")
    monkeypatch.setenv("IDF_PYTHON_ENV_PATH", stale)
    monkeypatch.setenv("IDF_TOOLS_PATH", str(tools))
    inst = d._install_for(str(root))
    assert inst.python_env and inst.python_env.endswith("idf6.1_py3.14_env")

    class R:
        returncode = 0
        stdout = f"PATH=/x:$PATH\nIDF_PYTHON_ENV_PATH={stale}\n"
        stderr = ""

    monkeypatch.setattr(d.subprocess, "run", lambda *a, **k: R())
    env = d.idf_export_env(str(root))
    assert env["IDF_PYTHON_ENV_PATH"].endswith("idf6.1_py3.14_env")
    assert d.python_env_ok(env) is True
