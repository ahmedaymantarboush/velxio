"""Unit tests for the esp32-debug WebSocket proxy route.

Two layers, both without QEMU:
  * the RSP helpers (_rsp_packet, _read_rsp_packet, _prime) against in-memory
    streams;
  * the websocket endpoint against a fake gdbstub: a thread-backed TCP server
    that answers the proxy's priming qSupported and then echoes one reply per
    packet, with the manager monkeypatched to point at it.
"""
from __future__ import annotations

import asyncio
import socket
import threading
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import esp32_debug as dbg
from app.services.esp32_lib_manager import esp_lib_manager


def _app() -> FastAPI:
    app = FastAPI()
    app.include_router(dbg.router, prefix='/api/simulation')
    return app


def _checksum(payload: bytes) -> bytes:
    return ('%02x' % (sum(payload) & 0xFF)).encode()


def _packet(payload: bytes) -> bytes:
    return b'$' + payload + b'#' + _checksum(payload)


class _FakeInstance:
    """Stands in for esp32_lib_manager._WorkerInstance."""

    def __init__(self, debug_port: int = 0, running: bool = True):
        self.debug_port = debug_port
        self.running = running


class _FakeGdbStub:
    """Minimal RSP server: consumes one packet, sends the queued reply."""

    def __init__(self, replies: list[bytes]):
        self.replies = list(replies)
        self.received: list[bytes] = []
        self.sock = socket.socket()
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(('127.0.0.1', 0))
        self.sock.listen(1)
        self.port = self.sock.getsockname()[1]
        self.thread = threading.Thread(target=self._serve, daemon=True)
        self.thread.start()

    def _read_packet(self, conn: socket.socket) -> bytes:
        buf = b''
        while b'$' not in buf:
            chunk = conn.recv(1)
            if not chunk:
                raise EOFError
            buf += chunk
        payload = b''
        while True:
            c = conn.recv(1)
            if c == b'#':
                conn.recv(2)  # checksum
                return payload
            payload += c

    def _serve(self) -> None:
        try:
            conn, _ = self.sock.accept()
            with conn:
                for reply in self.replies:
                    payload = self._read_packet(conn)
                    self.received.append(payload)
                    conn.sendall(b'+' + _packet(reply))
        except (EOFError, OSError):
            pass

    def wait_received(self, n: int, timeout: float = 5.0) -> None:
        deadline = time.time() + timeout
        while len(self.received) < n and time.time() < deadline:
            time.sleep(0.01)

    def close(self) -> None:
        self.sock.close()


# ── RSP helpers ────────────────────────────────────────────────────────────


def test_rsp_packet_checksum():
    assert dbg._rsp_packet(b'qSupported') == b'$qSupported#%02x' % (sum(b'qSupported') & 0xFF)
    assert dbg._rsp_packet(b'') == b'$#00'


def _feed_reader(data: bytes) -> asyncio.StreamReader:
    reader = asyncio.StreamReader()
    reader.feed_data(data)
    reader.feed_eof()
    return reader


def test_read_rsp_packet_skips_acks():
    async def main():
        reader = _feed_reader(b'+++$OK#9a')
        assert await dbg._read_rsp_packet(reader, 1.0) == b'OK'
    asyncio.run(main())


def test_read_rsp_packet_reads_payload_before_hash():
    async def main():
        reader = _feed_reader(_packet(b'T05thread:1;'))
        assert await dbg._read_rsp_packet(reader, 1.0) == b'T05thread:1;'
    asyncio.run(main())


def test_read_rsp_packet_timeout():
    async def main():
        reader = asyncio.StreamReader()  # never fed
        with pytest.raises(asyncio.TimeoutError):
            await dbg._read_rsp_packet(reader, 0.05)
    asyncio.run(main())


def test_prime_sends_qsupported_and_discards_reply():
    asyncio.run(_prime_check())


async def _prime_check():
    reader = _feed_reader(_packet(b'PacketSize=4000'))
    writes: list[bytes] = []

    class _Writer:
        def write(self, data: bytes) -> None:
            writes.append(data)

        async def drain(self) -> None:
            return None

    await dbg._prime(_Writer(), reader)  # type: ignore[arg-type]
    assert writes == [_packet(b'qSupported')]


# ── websocket endpoint ─────────────────────────────────────────────────────


@pytest.fixture
def patched_manager(monkeypatch: pytest.MonkeyPatch):
    def _patch(instance):
        monkeypatch.setattr(esp_lib_manager, 'get_instance', lambda client_id: instance)

    yield _patch


def test_error_frame_when_no_simulation(patched_manager):
    patched_manager(None)
    client = TestClient(_app())
    with client.websocket_connect('/api/simulation/esp32-debug/abc::board1') as ws:
        msg = ws.receive_json()
        assert msg['type'] == 'error'
        assert 'No ESP32 simulation is running' in msg['message']


def test_error_frame_when_started_without_debug(patched_manager):
    patched_manager(_FakeInstance(debug_port=0))
    client = TestClient(_app())
    with client.websocket_connect('/api/simulation/esp32-debug/abc::board1') as ws:
        msg = ws.receive_json()
        assert msg['type'] == 'error'
        assert 'without debugging' in msg['message']


def test_error_frame_when_stub_unreachable(patched_manager):
    # A port nothing listens on (bound-then-released to get a free one).
    probe = socket.socket()
    probe.bind(('127.0.0.1', 0))
    port = probe.getsockname()[1]
    probe.close()
    patched_manager(_FakeInstance(debug_port=port))
    client = TestClient(_app())
    with client.websocket_connect('/api/simulation/esp32-debug/abc::board1') as ws:
        msg = ws.receive_json()
        assert msg['type'] == 'error'
        assert 'Could not reach the simulator debugger' in msg['message']


def test_proxy_primes_then_pipes_bytes(patched_manager):
    stub = _FakeGdbStub(replies=[b'PacketSize=4000', b'T05thread:1;'])
    try:
        patched_manager(_FakeInstance(debug_port=stub.port))
        client = TestClient(_app())
        with client.websocket_connect('/api/simulation/esp32-debug/s::b') as ws:
            # The proxy primed the stub itself; the browser's own traffic is
            # next. Send a '?' halt-reason query, expect the stub's reply
            # piped back byte-for-byte.
            ws.send_bytes(_packet(b'?'))
            data = ws.receive_bytes()
            assert data == b'+' + _packet(b'T05thread:1;')
        stub.wait_received(2)
        # First packet the stub saw was the proxy's priming qSupported.
        assert stub.received[0] == b'qSupported'
        assert stub.received[1] == b'?'
    finally:
        stub.close()
