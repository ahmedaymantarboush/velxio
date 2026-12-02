"""Unit tests for app.services.esp32_elf_symbols — the stdlib ELF32
function-symbol parser behind the compile response's `debug_symbols`.

Pure Python (a synthetic ELF built with struct, plus one real fixture ELF
from the repo), no toolchain or QEMU involved.
"""
from __future__ import annotations

import struct
from pathlib import Path

import pytest

from app.services import esp32_elf_symbols as syms

REPO_ROOT = Path(__file__).resolve().parents[2]
FIXTURE_ELF = REPO_ROOT / 'esp32s3-i2s-fixtures' / 'out' / 'gpio_toggle.elf'

# app_main's address in the fixture build, per `readelf -s gpio_toggle.elf`.
APP_MAIN_ADDR = 0x42008F9C


def _synthetic_elf32(entries: list[tuple[str, int, int, int]]) -> bytes:
    """Minimal little-endian ELF32 with one SHT_SYMTAB section and its
    string table. entries: (name, value, size, st_info)."""
    strtab = b'\x00'
    name_offs: list[int] = []
    for name, _, _, _ in entries:
        name_offs.append(len(strtab))
        strtab += name.encode() + b'\x00'

    symtab = b''
    for (name, value, size, info), name_off in zip(entries, name_offs):
        symtab += struct.pack('<IIIBBH', name_off, value, size, info, 0, 1)

    ehdr_size = 52
    symtab_off = ehdr_size
    strtab_off = symtab_off + len(symtab)
    shoff = strtab_off + len(strtab)
    # pad section headers to 8-byte alignment for realism
    shoff = (shoff + 7) & ~7

    # ELF header
    ident = b'\x7fELF' + bytes([1, 1, 1, 0]) + bytes(8)  # 32-bit, LE
    ehdr = ident + struct.pack(
        '<HHIIIIIHHHHHH',
        2,          # ET_EXEC
        94,         # EM_XTENSA
        1,          # version
        0x40000000, # entry
        0,          # phoff
        shoff,      # shoff
        0,          # flags
        ehdr_size,  # ehsize
        0, 0,       # phentsize, phnum
        40,         # shentsize
        3,          # shnum: null, symtab, strtab
        2,          # shstrndx -> strtab (name lookup unused by the parser)
    )
    assert len(ehdr) == ehdr_size

    def shdr(sh_type: int, offset: int, size: int, link: int) -> bytes:
        # name(4) type(4) flags(4) addr(4) offset(4) size(4) link(4) info(4)
        # addralign(4) entsize(4)
        return struct.pack('<IIIIIIIIII', 0, sh_type, 0, 0, offset, size, link, 0, 4, 16)

    blob = ehdr + symtab + strtab
    blob += bytes(shoff - len(blob))
    blob += bytes(40)  # null section
    blob += shdr(2, symtab_off, len(symtab), 2)   # SHT_SYMTAB, link -> strtab
    blob += shdr(3, strtab_off, len(strtab), 0)   # SHT_STRTAB
    return blob


STT_FUNC = 2
STT_OBJECT = 1


class TestGarbageInput:
    def test_empty(self):
        assert syms.function_symbols(b'') == []

    def test_short(self):
        assert syms.function_symbols(b'\x7fELF') == []

    def test_not_elf(self):
        assert syms.function_symbols(b'MZ' + bytes(100)) == []

    def test_64_bit_rejected(self):
        elf = bytearray(_synthetic_elf32([('f', 0x1000, 16, STT_FUNC)]))
        elf[4] = 2  # ELFCLASS64
        assert syms.function_symbols(bytes(elf)) == []

    def test_truncated_section_headers(self):
        elf = _synthetic_elf32([('f', 0x1000, 16, STT_FUNC)])[:60]
        assert syms.function_symbols(elf) == []

    def test_missing_file(self, tmp_path: Path):
        assert syms.function_symbols_from(tmp_path / 'nope.elf') == []


class TestSyntheticElf:
    def test_parses_func_symbols_sorted_by_address(self):
        elf = _synthetic_elf32([
            ('beta', 0x42000200, 64, STT_FUNC),
            ('alpha', 0x42000100, 32, STT_FUNC),
            ('data_obj', 0x3F000000, 8, STT_OBJECT),
        ])
        out = syms.function_symbols(elf)
        assert out == [
            ['alpha', 0x42000100, 32],
            ['beta', 0x42000200, 64],
        ]

    def test_skips_zero_value_and_unnamed(self):
        elf = _synthetic_elf32([
            ('noaddr', 0, 16, STT_FUNC),
            ('real', 0x42000100, 16, STT_FUNC),
        ])
        assert syms.function_symbols(elf) == [['real', 0x42000100, 16]]

    def test_dedupes_names(self):
        elf = _synthetic_elf32([
            ('dup', 0x42000100, 16, STT_FUNC),
            ('dup', 0x42000100, 16, STT_FUNC),
        ])
        assert len(syms.function_symbols(elf)) == 1

    def test_cap_keeps_largest(self, monkeypatch: pytest.MonkeyPatch):
        monkeypatch.setattr(syms, 'MAX_SYMBOLS', 2)
        elf = _synthetic_elf32([
            ('small', 0x1000, 4, STT_FUNC),
            ('big', 0x2000, 400, STT_FUNC),
            ('mid', 0x3000, 40, STT_FUNC),
        ])
        out = syms.function_symbols(elf)
        assert [r[0] for r in out] == ['big', 'mid']
        # address-ordered for the panel's binary search even after the cap
        assert [r[1] for r in out] == sorted(r[1] for r in out)


@pytest.mark.skipif(not FIXTURE_ELF.exists(), reason='fixture ELF not in this checkout')
class TestRealFixtureElf:
    def test_app_main_found_at_build_address(self):
        out = syms.function_symbols(FIXTURE_ELF.read_bytes())
        names = {r[0]: r for r in out}
        assert 'app_main' in names
        assert names['app_main'][1] == APP_MAIN_ADDR
        assert names['app_main'][2] > 0

    def test_sorted_and_capped(self):
        out = syms.function_symbols(FIXTURE_ELF.read_bytes())
        assert len(out) > 50  # a real IDF app links far more than the sketch
        assert len(out) <= syms.MAX_SYMBOLS
        addrs = [r[1] for r in out]
        assert addrs == sorted(addrs)
