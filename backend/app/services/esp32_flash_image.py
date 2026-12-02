"""Helpers for ESP32 flash images shared between the in-process bridge and
the subprocess worker.

The ESP-IDF compiler in `espidf_compiler.py` builds a full 4 MB merged flash
image and then **trims the trailing 0xFF padding** before serializing the
binary into the JSON compile response (issue #101 — sending the full 4 MB
gave a ~5.5 MB base64 string that nginx / Cloudflare would buffer-fail with
"No response from server"). The frontend stores the trimmed bytes; this
module re-pads them on the receiving side just before QEMU attaches the
image as an MTD drive — QEMU rejects flash sizes that aren't a power-of-2
megabyte (2 / 4 / 8 / 16 MB).

This is a lossless round trip: bytes after `last_used` in the compiler's
merge are 0xFF by construction, so trim → pad reproduces the original
image byte-for-byte.
"""

from __future__ import annotations

import re

# Sizes QEMU's esp32-picsimlab MTD layer accepts. ESP32 / S3 / C3 builds
# all default to 4 MB (CONFIG_ESPTOOLPY_FLASHSIZE_4MB). We only ever
# round UP — never down.
_VALID_FLASH_SIZES = [s * 1024 * 1024 for s in (2, 4, 8, 16)]
_MIN_FLASH_BYTES = 4 * 1024 * 1024


# Flash-size nibble (high 4 bits of byte 3 of the 2nd-stage bootloader image
# header, esptool "flash_size" field) -> bytes.
# Only nibbles 0-4 (1..16 MB) are honoured: QEMU accepts nothing above 16 MB,
# and a corrupt header must not turn into a misleading "too large" error.
_HEADER_FLASH_SIZES = {0: 1, 1: 2, 2: 4, 3: 8, 4: 16}

# The 2nd-stage bootloader sits at 0x0 on ESP32-S3/C3/C6, at 0x1000 on the
# classic ESP32 / S2 and at 0x2000 on P4 / C5.
_HEADER_OFFSETS = (0x0, 0x1000, 0x2000)


def header_flash_size(fw_bytes: bytes) -> int:
    """Flash size the bootloader header in `fw_bytes` was built for, in bytes,
    or 0 when no ESP image header (magic 0xE9) is found (e.g. MicroPython)."""
    for off in _HEADER_OFFSETS:
        if len(fw_bytes) >= off + 4 and fw_bytes[off] == 0xE9:
            return _HEADER_FLASH_SIZES.get(fw_bytes[off + 3] >> 4, 0) * 1024 * 1024
    return 0


def pad_to_flash_size(fw_bytes: bytes) -> bytes:
    """Pad `fw_bytes` with 0xFF up to the next valid QEMU flash size.

    Returns the input unchanged when it's already at or above a valid size.
    Raises `ValueError` if the firmware exceeds the largest size we accept
    (16 MB) — at that point something is wrong with the upstream merge.
    """
    # The image header says how much flash the firmware was built for. ESP-IDF
    # 5.5/6.x probes the chip at boot and aborts ("Detected size(4096k) smaller
    # than the size in the binary image header(16384k)") when the QEMU flash is
    # smaller, so never go below it (an ESP32-S3-CAM N16R8 build is 16 MB).
    wanted = max(len(fw_bytes), _MIN_FLASH_BYTES, header_flash_size(fw_bytes))
    target = next(
        (s for s in _VALID_FLASH_SIZES if s >= wanted),
        None,
    )
    if target is None:
        raise ValueError(
            f'ESP32 firmware too large for QEMU: {len(fw_bytes)} bytes (max 16 MB)'
        )
    if len(fw_bytes) >= target:
        return fw_bytes
    return fw_bytes + b'\xff' * (target - len(fw_bytes))


_MICROPYTHON_BANNER = re.compile(rb'MicroPython v\d+\.\d+')


def firmware_is_micropython(image: bytes) -> bool:
    """True when a flash image carries a MicroPython app.

    The REPL banner ("MicroPython v1.28.0 on 2026-04-06; ...") is a string
    literal in every build's .rodata, so its prefix is the signature. The
    `esp_app_desc_t` every ESP-IDF app carries would be the principled place
    to look, but MicroPython builds leave its `version` and `project_name`
    fields all zeros (checked against ESP32_GENERIC v1.28.0: only `time`,
    `date` and `idf_ver` are filled in), so it says nothing there.
    """
    return _MICROPYTHON_BANNER.search(image) is not None
