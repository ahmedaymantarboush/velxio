"""
Shared pytest configuration for all backend tests.

Adds backend/ to sys.path so tests can import from `app.*` without
needing individual sys.path hacks in each file.
"""
import sys
from pathlib import Path

# Project root / backend/
BACKEND_DIR = Path(__file__).parent.parent.parent / 'backend'
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


# ── A skipped wasmtime test is a failure where it must run ────────────────────
#
# About thirty worker tests (the MPU-6050, BMP280, PN532 rigs and others) skip
# themselves when wasmtime is missing. That is right on a laptop and wrong in CI:
# a suite that reports green while skipping them proves less than it says.
# With CI or REQUIRE_WASMTIME=1 set, a skip whose reason names wasmtime fails.
import os
import pytest


def _require_wasmtime() -> bool:
    return os.environ.get('REQUIRE_WASMTIME') == '1' or os.environ.get('CI', '').lower() == 'true'


def _skip_reason(report) -> str:
    longrepr = report.longrepr
    if isinstance(longrepr, tuple) and len(longrepr) == 3:
        return str(longrepr[2])
    return str(longrepr)


def _fail_wasmtime_skip(report) -> None:
    if report.skipped and _require_wasmtime() and 'wasmtime' in _skip_reason(report).lower():
        reason = _skip_reason(report)
        report.outcome = 'failed'
        report.longrepr = (f'skipped for a missing wasmtime, which is required here '
                           f'(CI or REQUIRE_WASMTIME=1): {reason}')


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    _fail_wasmtime_skip(outcome.get_result())


@pytest.hookimpl(hookwrapper=True)
def pytest_make_collect_report(collector):
    outcome = yield
    _fail_wasmtime_skip(outcome.get_result())
