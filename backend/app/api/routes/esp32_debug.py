"""Debug proxy: bridges the browser's debug panel to the gdbstub of the
client's running ESP32 worker.

The worker starts QEMU's gdb server (`-gdb tcp:127.0.0.1:PORT`) when its
start message asks for debug; this route proxies the Raw Serial Protocol
(RSP) bytes between a WebSocket and that loopback TCP port, so the panel in
the browser can pause / continue / step / read registers and memory and set
breakpoints without any local tooling.

Two stub behaviours shape this file (both verified against the qemu-as-library
build the worker embeds, QEMU 9.2):

  * A TCP connection whose very first byte is the Ctrl-C interrupt (0x03) is
    ignored by the stub — the interrupt only lands once the channel has seen
    a real packet. A debugging frontend that opens with "pause" would hang.
    So on connect this proxy primes the channel itself: it sends a qSupported
    query and discards the reply before piping anything to the browser.
  * The stub serves ONE connection at a time. A reconnect (panel closed and
    reopened) must close the previous TCP session first; qemu accepts the
    next connection only after the old one is gone.

The proxy is byte-transparent after priming: the browser speaks plain RSP.
Frames are binary. A failure before the pipe is up (no worker, worker
started without debug, stub unreachable) is reported as one JSON text frame
`{"type":"error","message":...}` and a clean close.
"""

import asyncio
import json
import logging

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.services.esp32_lib_manager import esp_lib_manager

logger = logging.getLogger(__name__)

router = APIRouter()

# How long to wait for the stub's answer while priming the channel.
_PRIME_TIMEOUT_S = 5.0


def _rsp_packet(payload: bytes) -> bytes:
    return b'$' + payload + b'#' + ('%02x' % (sum(payload) & 0xFF)).encode()


async def _read_rsp_packet(reader: asyncio.StreamReader, timeout: float) -> bytes:
    """Read one RSP packet (`$...#cc`), skipping stray acks; returns the
    payload between $ and #. Raises on timeout/EOF."""
    async def _one() -> bytes:
        while True:
            b = await reader.readexactly(1)
            if b == b'$':
                break
            # b'+' / b'-' acks and stray bytes: skip
        payload = bytearray()
        while True:
            c = await reader.readexactly(1)
            if c == b'#':
                await reader.readexactly(2)  # checksum
                return bytes(payload)
            payload += c

    return await asyncio.wait_for(_one(), timeout)


async def _prime(writer: asyncio.StreamWriter, reader: asyncio.StreamReader) -> None:
    """Open the RSP conversation so a later Ctrl-C is honoured (see module
    docstring). The reply is discarded — the browser's own handshake follows
    on the proxied channel."""
    writer.write(_rsp_packet(b'qSupported'))
    await writer.drain()
    await _read_rsp_packet(reader, _PRIME_TIMEOUT_S)


@router.websocket('/esp32-debug/{client_id}')
async def esp32_debug_websocket(websocket: WebSocket, client_id: str):
    await websocket.accept()

    async def _fail(message: str) -> None:
        logger.info('[%s] esp32-debug: %s', client_id, message)
        try:
            await websocket.send_text(json.dumps(
                {'type': 'error', 'message': message}))
        except Exception:
            pass
        try:
            await websocket.close()
        except Exception:
            pass

    inst = esp_lib_manager.get_instance(client_id)
    if inst is None or not inst.running:
        await _fail('No ESP32 simulation is running. Start the board first.')
        return
    port = inst.debug_port
    if not port:
        await _fail('This simulation was started without debugging. '
                    'Open the debug panel and start the board again.')
        return

    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection('127.0.0.1', port), timeout=5.0)
    except Exception as exc:
        await _fail(f'Could not reach the simulator debugger: {type(exc).__name__}: {exc}')
        return

    try:
        await _prime(writer, reader)
    except Exception as exc:
        logger.warning('[%s] esp32-debug prime failed: %r', client_id, exc)
        writer.close()
        await _fail('The simulator debugger did not answer its handshake.')
        return

    logger.info('[%s] esp32-debug proxied to gdbstub on 127.0.0.1:%d', client_id, port)

    async def ws_to_tcp() -> None:
        while True:
            data = await websocket.receive_bytes()
            writer.write(data)
            await writer.drain()

    async def tcp_to_ws() -> None:
        while True:
            chunk = await reader.read(4096)
            if not chunk:
                return
            await websocket.send_bytes(chunk)

    tasks = [asyncio.create_task(ws_to_tcp()), asyncio.create_task(tcp_to_ws())]
    try:
        done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for t in pending:
            t.cancel()
    except (WebSocketDisconnect, ConnectionError, asyncio.IncompleteReadError):
        pass
    except Exception as exc:  # noqa: BLE001 — the panel gets a close either way
        logger.debug('[%s] esp32-debug pipe ended: %r', client_id, exc)
    finally:
        for t in tasks:
            t.cancel()
        try:
            writer.close()
            await writer.wait_closed()
        except Exception:
            pass
        try:
            await websocket.close()
        except Exception:
            pass
