"""Function symbols out of a 32-bit ELF, dependency-free, for the debug panel.

The ESP-IDF compiler leaves `velxio-sketch.elf` in its build dir; the debug
panel needs name ↔ address to offer breakpoints by function name and to say
which function the guest stopped in. This reads the ELF symbol table
(SHT_SYMTAB) with struct only — no pyelftools, no new pip dependency, in the
spirit of `_elf32_facts` in espidf_compiler.py — and returns the FUNC symbols
as a compact list.

Only names and addresses leave the file: a hardware build's ELF carries the
user's own network secrets in .rodata (compile.py keeps that image off
disk), and the symbol table holds none of it.

Result rows are [name, address, size], sorted by address, capped at
MAX_SYMBOLS entries (a full ESP-IDF app links several thousand functions;
past the cap the smallest are dropped — IDF glue and inlines cluster there,
the sketch's own functions are rarely among them).
"""

from __future__ import annotations

import logging
import struct
from pathlib import Path

logger = logging.getLogger(__name__)

MAX_SYMBOLS = 40000

_SHT_SYMTAB = 2
_STT_FUNC = 2
_STT_OBJECT = 1


def function_symbols(elf_bytes: bytes) -> list[list]:
    """[[name, addr, size], ...] sorted by address; [] on any parse trouble
    (a build without symbols is a degraded debug panel, not an error)."""
    try:
        return _parse(elf_bytes)
    except Exception as exc:  # noqa: BLE001 — corrupt ELF must not fail a compile
        logger.warning('ELF symbol scan failed: %r', exc)
        return []


def data_symbols(elf_bytes: bytes) -> list[list]:
    """[[name, addr, size], ...] for variables (STT_OBJECT), address-sorted.
    Names and addresses only, same rule as function_symbols."""
    try:
        return _parse(elf_bytes, _STT_OBJECT)
    except Exception as exc:  # noqa: BLE001
        logger.warning('ELF data symbol scan failed: %r', exc)
        return []


def data_symbols_from(path: Path) -> list[list]:
    try:
        data = path.read_bytes()
    except OSError as exc:
        logger.warning('ELF symbol scan: %s unreadable: %r', path, exc)
        return []
    return data_symbols(data)


def function_symbols_from(path: Path) -> list[list]:
    try:
        data = path.read_bytes()
    except OSError as exc:
        logger.warning('ELF symbol scan: %s unreadable: %r', path, exc)
        return []
    return function_symbols(data)


def _parse(b: bytes, want: int = _STT_FUNC) -> list[list]:
    if len(b) < 52 or b[:4] != b'\x7fELF':
        return []
    is32 = b[4] == 1
    le = b[5] == 1
    if not is32:
        return []
    e = '<' if le else '>'
    u16 = lambda off: struct.unpack_from(e + 'H', b, off)[0]
    u32 = lambda off: struct.unpack_from(e + 'I', b, off)[0]

    shoff = u32(32)
    shentsize = u16(46)
    shnum = u16(48)
    if shoff == 0 or shnum == 0 or shentsize < 40:
        return []

    def section(i: int) -> tuple[int, int, int, int]:
        off = shoff + i * shentsize
        if off + 40 > len(b):
            raise ValueError('section header past EOF')
        # name(4) type(4) flags(4) addr(4) offset(4) size(4) link(4) ...
        return u32(off + 4), u32(off + 16), u32(off + 20), u32(off + 24)

    out: list[list] = []
    seen: set[str] = set()
    for i in range(shnum):
        sh_type, sh_offset, sh_size, sh_link = section(i)
        if sh_type != _SHT_SYMTAB or sh_size == 0:
            continue
        _, str_off, str_size, _ = section(sh_link)
        if str_off + str_size > len(b) or sh_offset + sh_size > len(b):
            continue

        def name_at(idx: int) -> str:
            start = str_off + idx
            if idx >= str_size:
                return ''
            end = b.find(b'\x00', start, str_off + str_size)
            if end < 0:
                return ''
            return b[start:end].decode('utf-8', errors='replace')

        # ELF32 symbol entry: name(4) value(4) size(4) info(1) other(1) shndx(2)
        for off in range(sh_offset, sh_offset + sh_size - 15, 16):
            st_name, st_value, st_size = struct.unpack_from(e + 'III', b, off)
            st_info = b[off + 12]
            if (st_info & 0x0F) != want or st_value == 0 or st_name == 0:
                continue
            name = name_at(st_name)
            if not name or name in seen:
                continue
            seen.add(name)
            out.append([name, st_value, st_size])

    # Keep the biggest functions past the cap (see module docstring), then
    # hand the panel an address-ordered list for binary search.
    if len(out) > MAX_SYMBOLS:
        out.sort(key=lambda r: r[2], reverse=True)
        out = out[:MAX_SYMBOLS]
    out.sort(key=lambda r: r[1])
    return out
