"""IDF 6.2 hung in QEMU right after the core-dump partition log line: the usb
serial-jtag connection monitor (SECONDARY init 230) calls
rtc_clk_bbpll_add_consumer(), which spins on I2C_MST_BBPLL_CAL_DONE, a bit the
emulated chip never raises. The template redirects both consumer calls to
no-ops at link time. These tests keep the wrap and the stubs in step."""
import re
from pathlib import Path

CMAKE = (Path(__file__).parent.parent / 'app' / 'services'
         / 'esp-idf-template' / 'CMakeLists.txt').read_text(encoding='utf-8')

SYMS = ('rtc_clk_bbpll_add_consumer', 'rtc_clk_bbpll_remove_consumer')


def test_every_wrapped_symbol_has_a_stub():
    for sym in SYMS:
        assert f'-Wl,--wrap={sym}' in CMAKE
        assert f'void __wrap_{sym}(void) {{}}' in CMAKE


def test_shim_is_linked_into_the_elf_after_project():
    assert CMAKE.index('project(velxio-sketch)') < CMAKE.index('target_sources(${CMAKE_PROJECT_NAME}.elf')
    assert 'velxio_qemu_shims.c' in CMAKE


def test_no_wrap_without_stub():
    wrapped = set(re.findall(r'--wrap=(\w+)', CMAKE))
    stubs = set(re.findall(r'__wrap_(\w+)\(void\)', CMAKE))
    assert wrapped == stubs
