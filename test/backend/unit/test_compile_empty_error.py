"""
An exception whose str() is empty (MemoryError, TimeoutError) must never
reach the editor as error='' — that rendered as a bare ✕ with no text
(2026-12-03: a 6.5MB single-TU model_onnx.c build died this way on a
memory-constrained box, and nothing anywhere said MemoryError).

The catch-all in _compile_job now names the exception type and appends
the tail of the streamed build log so the console shows what died and
where the build got to.
"""
import asyncio
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "backend"))

from app.api.routes import compile as compile_module


def _request() -> SimpleNamespace:
    return SimpleNamespace(
        board_fqbn="esp32:esp32:esp32s3",
        project_id=None,
        board_kind=None,
        example_id=None,
        initiated_by=None,
        spiffs_files=None,
    )


class TestCompileJobEmptyError(unittest.TestCase):
    def setUp(self):
        compile_module.COMPILE_JOBS.clear()

    def _run_job(self, exc: BaseException, stdout_buffer: str = "") -> dict:
        job_id = "job-empty-error-test"
        compile_module.COMPILE_JOBS[job_id] = {
            "state": "pending",
            "stage": "queued",
            "started_at": time.time(),
            "key": "k",
        }
        async def boom(*args, **kwargs):
            if stdout_buffer:
                # The job stream starts empty; the compiler appends lines as
                # it works. Simulate that instead of pre-seeding the buffer.
                compile_module.COMPILE_JOBS[job_id]["stdout_buffer"] = stdout_buffer
            raise exc

        async def noop_metric(**kwargs):
            return None

        with mock.patch.object(compile_module, "_run_compile", boom), \
             mock.patch.object(compile_module, "_record_async_metric", noop_metric):
            asyncio.run(
                compile_module._compile_job(
                    job_id=job_id,
                    request=_request(),
                    files=[],
                    user_id=None,
                )
            )
        return compile_module.COMPILE_JOBS[job_id]

    def test_memory_error_is_named_not_empty(self):
        job = self._run_job(MemoryError())
        self.assertEqual(job["state"], "error")
        self.assertTrue(job["error"], "error must never be empty")
        self.assertIn("MemoryError", job["error"])

    def test_timeout_error_is_named_not_empty(self):
        job = self._run_job(TimeoutError())
        self.assertIn("TimeoutError", job["error"])

    def test_error_with_message_keeps_message_and_type(self):
        job = self._run_job(OSError("disk full"))
        self.assertIn("OSError", job["error"])
        self.assertIn("disk full", job["error"])

    def test_build_log_tail_is_appended(self):
        tail_line = "[999/1000] Building model_onnx.c.obj"
        job = self._run_job(MemoryError(), stdout_buffer=f"lots of output\n{tail_line}\n")
        self.assertIn("Last build output:", job["error"])
        self.assertIn(tail_line, job["error"])


if __name__ == "__main__":
    unittest.main()
